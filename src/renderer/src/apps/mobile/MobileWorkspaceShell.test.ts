import { computed, nextTick, provide, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UploadViewGroup } from '../../services/dicomRegistration'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import { createDefaultVolumeRenderConfig } from '../../composables/workspace/volume/volumeRenderConfig'
import MobileWorkspaceApp from './MobileWorkspaceApp.vue'
import MobileCompareStackViewport from './MobileCompareStackViewport.vue'
import MobileStackViewport from './MobileStackViewport.vue'
import { mockCanvasPaint } from '../../components/viewer/views/numericPaintTestUtils'
import * as sliceRuntime from '../../rendering/slice/runtime'
import { createMprSlabReading, MPR_SLAB_READING } from '../../composables/workspace/views/mprSlabReading'
import { useKeySliceNavigation } from '../../composables/workspace/slices/useKeySliceNavigation'
import { registerPresentedExportPane } from '../../rendering/presentedExportFrame'
import { createRenderedImageUrlRegistry } from '../../composables/workspace/views/renderedImageUrlRegistry'
import * as workspaceExport from '../../composables/workspace/export/useWorkspaceViewExport'
import LocalAiDialog from '../../components/workspace/segmentation/LocalAiDialog.vue'
import { setCtAiEnabled } from '../../composables/ui/ctAiPreference'
import { localAiApi } from '../../services/localAi'
import { api } from '../../services/api'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport } from '../../rendering/slice/runtime'
import { LOCAL_AI_TARGET, type LocalAiTarget } from '../../composables/segmentation/useLocalAi'
import type { FolderSeriesItem, MprSegmentationConfig, ViewerTabItem } from '../../types/viewer'

const postApiMock = vi.fn()
const postDicomUploadMock = vi.fn()
const setApiBaseURLMock = vi.fn()
const getBackendStatusMock = vi.fn()
const chooseFolderMock = vi.fn()
const mockMobileRuntime = vi.hoisted(() => ({ source: 'web-upload', chooseLanguage: vi.fn() }))
const mockLocale = vi.hoisted(() => ({ value: 'zh-CN' }))
const mockLocalAiTarget = ref<LocalAiTarget | null>(null)
let mockViewer: ReturnType<typeof createMockViewer>

function installLocalStorageMock(): void {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, String(value))
    }
  })
}

vi.mock('vuetify/components', () => ({ VApp: { template: '<div><slot /></div>' }, VMain: { template: '<div><slot /></div>' } }))
vi.mock('../../platform/pwaInstall', () => ({ registerPwaServiceWorker: vi.fn(async () => null) }))

vi.mock('../../composables/ui/useUiLocale', () => ({
  useUiLocale: () => ({
    locale: mockLocale,
    viewerCopy: computed(() => ({
      loadingSlice: (target: number, total: number, current: number) => `Loading ${target} / ${total}, showing ${current}`
    })),
    workspaceExportCopy: computed(() => ({
      cancel: 'Cancel',
      closeExportNotification: 'Close',
      editNameHint: 'Edit name',
      secondaryCaptureHint: 'Secondary capture may contain patient data.',
      export: 'Export',
      exportComplete: 'Export complete',
      exportFailed: 'Export failed',
      exportFailedMessage: 'Export failed',
      exportName: 'Export name',
      exportNotCompleted: 'Export not completed',
      invalidFileName: 'Invalid file name',
      openFileLocation: 'Open location',
      openLocationFailed: 'Open location failed',
      sentToDownloads: (formatLabel: string) => `${formatLabel} downloaded`,
      setExportName: 'Set export name',
      unableToExport: 'Unable to export',
      exportedTo: (location: string) => `Exported to ${location}`
    }))
  })
}))

vi.mock('./MobileSettingsOverlay.vue', () => ({ default: { name: 'MobileSettingsOverlay' } }))
vi.mock('../../components/sidebar/PacsBrowserDialog.vue', () => ({ default: { name: 'PacsBrowserDialog' } }))
vi.mock('../../components/viewer/overlays/MtfCurveDialog.vue', () => ({
  default: {
    name: 'MtfCurveDialog',
    props: ['isOpen', 'mtfItem'],
    emits: ['close'],
    template: '<div v-if="isOpen" data-testid="mobile-mtf-dialog"></div>'
  }
}))

vi.mock('../../components/workspace/VolumeRenderConfigPanel.vue', () => ({
  default: {
    props: ['config'],
    emits: ['close', 'configChange'],
    template: '<div data-testid="mobile-volume-config-panel"><button data-testid="mobile-volume-config-change" @click="$emit(\'configChange\', config)">Config</button></div>'
  }
}))

vi.mock('../../components/workspace/SurfaceRenderConfigPanel.vue', () => ({
  default: {
    props: ['config'],
    emits: ['close', 'configChange'],
    template: '<div data-testid="mobile-surface-config-panel"><button data-testid="mobile-surface-config-change" @click="$emit(\'configChange\', config)">Config</button></div>'
  }
}))

vi.mock('../../components/workspace/export/WorkspaceExportNameDialog.vue', () => ({
  default: {
    props: ['copy', 'error', 'extension', 'format', 'modelValue'],
    emits: ['cancel', 'confirm', 'update:modelValue', 'update:inputRef'],
    template: '<div data-testid="mobile-export-name-dialog"></div>'
  }
}))

vi.mock('../../components/workspace/export/WorkspaceExportNotice.vue', () => ({
  default: {
    props: ['copy', 'notice'],
    emits: ['close', 'openLocation'],
    template: '<div data-testid="mobile-export-notice"></div>'
  }
}))

vi.mock('../../composables/ui/useUiPreferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../composables/ui/useUiPreferences')>()
  const windowPresets = ref([
    {
      id: 'lung',
      source: 'system' as const,
      ww: 1500,
      wl: -600,
      accent: 'linear-gradient(135deg,#6fd3ff,#f7fbff)',
      labels: { 'zh-CN': 'Lung CN', 'en-US': 'Lung' }
    },
    {
      id: 'soft',
      source: 'custom' as const,
      ww: 400,
      wl: 40,
      accent: 'linear-gradient(135deg,#ffd0b6,#ff8452)',
      labels: { 'zh-CN': 'Soft CN', 'en-US': 'Soft Tissue' }
    }
  ])

  return {
    ...actual,
    useUiPreferences: () => ({
      addCustomWindowPreset: vi.fn(() => 'soft'),
      getWindowPresetLabel: (preset: { labels: Record<string, string> }) => preset.labels['zh-CN'],
      locale: mockLocale,
      mprSegmentationStylePreference: ref({
        thresholdColor: '#ff4df8',
        voiColor: '#22d3ee'
      }),
      pacsPreference: ref({
        activeProfileId: 'pacs-1',
        enabled: true,
        localSourceEnabled: true,
        profiles: [
          {
            id: 'pacs-1',
            name: 'Demo PACS',
            enabled: true,
            protocol: 'dicomweb'
          }
        ]
      }),
      exportPreference: ref({
        includeDicomAnnotations: true,
        includeDicomMeasurements: true,
        includePngAnnotations: true,
        includePngCornerInfo: true,
        includePngMeasurements: true,
        useDefaultFileName: true
      }),
      qaWaterMetrics: ref([
        { key: 'accuracy', enabled: true },
        { key: 'uniformity', enabled: true },
        { key: 'noise', enabled: true }
      ]),
      removeCustomWindowPresets: vi.fn(),
      roiStatOptions: ref([]),
      selectedPseudocolorKey: ref('bw'),
      selectedWindowPresetId: ref('lung'),
      setLocale: mockMobileRuntime.chooseLanguage,
      systemWindowPresets: windowPresets.value.filter((preset) => preset.source === 'system'),
      themeId: ref('industrial-utility'),
      viewportCornerInfoPreference: ref({
        topLeft: ['patientName'],
        topRight: ['patientSummary'],
        bottomLeft: ['windowLevel'],
        bottomRight: ['zoom'],
        typographyPreset: 'comfortable',
        colorMode: 'auto',
        customDarkColor: '#f8fafc',
        customLightColor: '#182334'
      }),
      windowPresets
    })
  }
})

vi.mock('./useMobileViewerPreferences', () => ({
  MOBILE_STACK_PLAYBACK_FPS_OPTIONS: [1, 2, 5, 10, 15, 30],
  useMobileViewerPreferences: () => ({
    defaultShowCornerInfo: ref(true),
    defaultShowPseudocolorBar: ref(true),
    defaultShowScaleBar: ref(true),
    gestureSensitivity: ref('normal'),
    mprDefaultTool: ref('crosshair'),
    mprDefaultViewport: ref('mpr-ax'),
    mprShowReferenceThumbnails: ref(true),
    orientationLock: ref('unlocked'),
    stackDefaultTool: ref('scroll'),
    stackPlaybackFps: ref(5),
    volumeDefaultTool: ref('rotate3d'),
    setDefaultShowCornerInfo: vi.fn(),
    setDefaultShowPseudocolorBar: vi.fn(),
    setDefaultShowScaleBar: vi.fn(),
    setGestureSensitivity: vi.fn(),
    setMprDefaultTool: vi.fn(),
    setMprDefaultViewport: vi.fn(),
    setMprShowReferenceThumbnails: vi.fn(),
    setOrientationLock: vi.fn(),
    setStackDefaultTool: vi.fn(),
    setStackPlaybackFps: vi.fn(),
    setVolumeDefaultTool: vi.fn()
  })
}))

vi.mock('../../services/apiBase', () => ({
  getApiBaseURL: () => 'http://127.0.0.1:8000',
  getBackendOrigin: () => 'http://127.0.0.1:8000',
  onApiBaseURLChange: vi.fn(() => vi.fn()),
  resolveBackendAssetUrl: (url: string) => url,
  setApiBaseURL: (...args: unknown[]) => setApiBaseURLMock(...args)
}))

vi.mock('../../services/typedApi', () => ({
  postApi: (...args: unknown[]) => postApiMock(...args),
  postDicomUpload: (...args: unknown[]) => postDicomUploadMock(...args)
}))

vi.mock('../../platform/runtime', () => ({
  viewerRuntime: {
    canChooseFolder: true,
    chooseFolder: (...args: unknown[]) => chooseFolderMock(...args),
    platform: 'web',
    get folderSourceMode() { return mockMobileRuntime.source },
    getBackendStatus: (...args: unknown[]) => getBackendStatusMock(...args)
  }
}))

vi.mock('../../composables/workspace/core/useViewerWorkspace', () => ({
  useViewerWorkspace: () => {
    provide(LOCAL_AI_TARGET, mockLocalAiTarget)
    provide(MPR_SLAB_READING, mockViewer.readings)
    const { openKeySlice } = useKeySliceNavigation({
      active: mockViewer.activeTab, series: mockViewer.seriesList, owner: () => 'current',
      identify: async (seriesId, index, dataVersion) => ({
        seriesId, index, dataVersion, sopInstanceUid: '2.25.' + (index + 1),
        total: mockViewer.seriesList.value.find(item => item.seriesId === seriesId)!.instanceCount
      }),
      requested: () => undefined, open: vi.fn(), warn: vi.fn(),
      jump: deltaY => mockViewer.handleViewportWheel({ viewportKey: 'single', deltaY, exact: true })
    })
    mockViewer.openKeySlice.mockImplementation(openKeySlice)
    return mockViewer
  }
}))

const keyVersion = 'volume::' + 'a'.repeat(64)
const secondVersion = 'volume::' + 'b'.repeat(64)
function starKey(seriesId: string, version = keyVersion) {
  return 'dicomvision-key-slice-stars:v2:' + JSON.stringify([seriesId, version])
}

function sliceIdentity(seriesId: string, index: number) {
  return { seriesId, index, total: 9, dataVersion: keyVersion, sopInstanceUid: '2.25.' + (index + 1) }
}

function seedStar(seriesId = 'series-1', sliceIndex = 4, version = keyVersion) {
  window.localStorage.setItem(starKey(seriesId, version), JSON.stringify([{ sliceIndex }]))
}

const panes: Array<() => void> = []
function paintRemote(index: number, total = 9, version = keyVersion, uid = '2.25.' + (index + 1)) {
  const shown = ref({ index, total, sopInstanceUid: uid })
  panes.push(registerPresentedExportPane({
    matches: (id, key) => id === 'view-1' && key === 'single',
    readIdentity: () => ({
      mode: 'remote', dataVersion: version, frameId: 'remote-' + shown.value.index, stackSource: shown.value
    }),
    read: () => null, readNumericCorners: () => null
  }))
  mockViewer.handleViewportWheel.mockImplementation(({ deltaY }) => {
    const destination = shown.value.index + deltaY
    shown.value = { index: destination, total, sopInstanceUid: '2.25.' + (destination + 1) }
  })
}

function createSeries(overrides: Partial<FolderSeriesItem> = {}): FolderSeriesItem {
  return {
    height: 512,
    instanceCount: 24,
    isImageSeries: true,
    modality: 'CT',
    seriesDescription: 'CT Demo',
    seriesId: 'series-1',
    width: 512,
    ...overrides
  } as FolderSeriesItem
}

function createStackTab(seriesId = 'series-1', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return {
    activeTool: 'pan',
    cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
    imageSrc: 'blob:image',
    key: 'stack-tab',
    orientation: { top: null, right: null, bottom: null, left: null, volumeQuaternion: null },
    pseudocolorPreset: 'bw',
    scaleBar: null,
    seriesId,
    seriesTitle: 'CT Demo',
    showCornerInfo: true,
    showScaleBar: true,
    sliceLabel: '1 / 24',
    title: 'CT Demo',
    transformState: { rotationDegrees: 0, horFlip: false, verFlip: false, zoom: 1, offsetX: 0, offsetY: 0 },
    viewId: 'view-1',
    viewType: 'Stack',
    windowLabel: 'WW 400 WL 40',
    ...overrides
  } as ViewerTabItem
}

function createMprTab(seriesId = 'series-1', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab(seriesId, {
    imageSrc: '',
    key: 'mpr-tab',
    sliceLabel: '',
    title: 'CT MPR',
    seriesModality: mockViewer.seriesList.value.find(series => series.seriesId === seriesId)?.modality ?? 'CT',
    viewId: '',
    viewType: 'MPR',
    viewportImages: {
      'mpr-ax': 'blob:ax',
      'mpr-cor': 'blob:cor',
      'mpr-sag': 'blob:sag'
    },
    viewportSliceLabels: {
      'mpr-ax': '2 / 8',
      'mpr-cor': '4 / 12',
      'mpr-sag': '6 / 10'
    },
    viewportViewIds: {
      'mpr-ax': 'view-ax',
      'mpr-cor': 'view-cor',
      'mpr-sag': 'view-sag'
    },
    ...overrides
  })
}

function createCompareTab(sourceSeriesId = 'series-1', targetSeriesId = 'series-2', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab(sourceSeriesId, {
    compareCornerInfos: {
      'compare-a': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
      'compare-b': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] }
    },
    compareImages: {
      'compare-a': 'blob:compare-a',
      'compare-b': 'blob:compare-b'
    },
    compareScaleBars: {
      'compare-a': null,
      'compare-b': null
    },
    compareSeriesIds: {
      'compare-a': sourceSeriesId,
      'compare-b': targetSeriesId
    },
    compareSeriesTitles: {
      'compare-a': 'Source CT',
      'compare-b': 'Target CT'
    },
    compareSliceLabels: {
      'compare-a': '1 / 10',
      'compare-b': '3 / 12'
    },
    compareViewIds: {
      'compare-a': 'compare-view-a',
      'compare-b': 'compare-view-b'
    },
    key: 'compare-tab',
    title: 'Compare',
    viewId: '',
    viewType: 'CompareStack',
    ...overrides
  })
}

function createVolumeTab(seriesId = 'series-1', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab(seriesId, {
    key: 'volume-tab',
    render3dMode: 'volume',
    title: 'CT 3D',
    viewId: 'volume-view',
    viewType: '3D',
    volumePreset: 'volumePreset:bone',
    ...overrides
  })
}

function createFourDTab(seriesId = 'series-1', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createMprTab(seriesId, {
    fourDIsPlaying: false,
    fourDPhaseCount: 4,
    fourDPhaseViewIds: { 1: { 'mpr-ax': 'view-ax', 'mpr-cor': 'view-cor', 'mpr-sag': 'view-sag' } },
    fourDPhaseIndex: 1,
    fourDPhaseItems: [
      { phaseIndex: 0, label: 'P1', seriesId: 'phase-1' },
      { phaseIndex: 1, label: 'P2', seriesId: 'phase-2' },
      { phaseIndex: 2, label: 'P3', seriesId: 'phase-3' },
      { phaseIndex: 3, label: 'P4', seriesId: 'phase-4' }
    ],
    fourDPlaybackFps: 2,
    key: 'four-d-tab',
    title: 'CT 4D',
    viewType: '4D',
    ...overrides
  })
}

function createPetTab(seriesId = 'pet-series', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab(seriesId, {
    key: 'pet-tab',
    seriesTitle: 'PET Demo',
    title: 'PET Demo',
    viewId: 'pet-view',
    viewType: 'PET',
    ...overrides
  })
}

function createFusionTab(overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab('ct-series', {
    fusionCornerInfos: {
      'fusion-ct-ax': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
      'fusion-pet-ax': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
      'fusion-overlay-ax': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
      'fusion-pet-cor-mip': { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] }
    },
    fusionImages: {
      'fusion-ct-ax': 'blob:ct',
      'fusion-pet-ax': 'blob:pet',
      'fusion-overlay-ax': 'blob:fusion',
      'fusion-pet-cor-mip': 'blob:mip'
    },
    fusionManualRegistration: false,
    fusionPseudocolorPresets: {
      'fusion-ct-ax': 'petct-rainbow',
      'fusion-pet-ax': 'petct-rainbow',
      'fusion-overlay-ax': 'petct-rainbow',
      'fusion-pet-cor-mip': 'petct-rainbow'
    },
    fusionScaleBars: {
      'fusion-ct-ax': null,
      'fusion-pet-ax': null,
      'fusion-overlay-ax': null,
      'fusion-pet-cor-mip': null
    },
    fusionSeriesIds: {
      ctSeriesId: 'ct-series',
      petSeriesId: 'pet-series'
    },
    fusionSliceLabels: {
      'fusion-ct-ax': '1 / 10',
      'fusion-pet-ax': '2 / 20',
      'fusion-overlay-ax': '1 / 10',
      'fusion-pet-cor-mip': '1 / 1'
    },
    fusionViewIds: {
      'fusion-ct-ax': 'fusion-ct',
      'fusion-pet-ax': 'fusion-pet',
      'fusion-overlay-ax': 'fusion-overlay',
      'fusion-pet-cor-mip': 'fusion-mip'
    },
    key: 'fusion-tab',
    title: 'PET/CT Fusion',
    viewId: '',
    viewType: 'PETCTFusion',
    ...overrides
  })
}

function createTagTab(seriesId = 'series-1', overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return createStackTab(seriesId, {
    imageSrc: '',
    key: 'tag-tab',
    tagSourceStatus: 'verified',
    tagDataVersion: 'volume::' + 'a'.repeat(64),
    tagIndex: 0,
    tagItems: [
      { depth: 0, keyword: 'PatientName', name: 'Patient Name', tag: '(0010,0010)', value: 'Demo', vr: 'PN' },
      { depth: 0, keyword: 'Modality', name: 'Modality', tag: '(0008,0060)', value: 'CT', vr: 'CS' }
    ],
    tagTotal: 2,
    title: 'DICOM Tag',
    viewId: '',
    viewType: 'Tag',
    ...overrides
  })
}

function createMockViewer() {
  const seriesList = ref<FolderSeriesItem[]>([])
  const selectedSeriesId = ref('')
  const activeTabValue = ref<ViewerTabItem | null>(null)
  return {
    readings: createMprSlabReading(key => activeTabValue.value?.key === key ? activeTabValue.value : undefined, vi.fn()),
    workspaceEpoch: ref(0),
    connectionState: ref('connected'),
    activeOperation: ref(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.scroll}`),
    activeTab: computed(() => activeTabValue.value),
    activeTabKey: ref(''),
    applyLoadedDicomSeries: vi.fn(),
    closeTab: vi.fn(),
    handleCompareSyncChange: vi.fn(),
    handleFusionRegistrationDrag: vi.fn(),
    handleHoverViewportChange: vi.fn(),
    handleFourDFpsChange: vi.fn(),
    handleFourDPhaseChange: vi.fn(),
    handleFourDPlaybackChange: vi.fn(),
    handleMtfClear: vi.fn(),
    handleMtfCommit: vi.fn(),
    handleMtfCopy: vi.fn(),
    handleMtfSelect: vi.fn(),
    handleMprCrosshair: vi.fn(),
    handleTagIndexChange: vi.fn(),
    handleMeasurementCreate: vi.fn(),
    handleMeasurementDelete: vi.fn(),
    handleVolumeConfigChange: vi.fn(),
    handleSurfaceConfigChange: vi.fn(),
    handleViewportDrag: vi.fn(),
    handleViewportWheel: vi.fn(),
    handleVolumeClip: vi.fn(),
    isLoadingFolder: ref(false),
    isViewLoading: ref(false),
    openLayoutView: vi.fn(),
    openSeriesCompare: vi.fn(),
    getUploadViewGroups: vi.fn((): UploadViewGroup[] => []),
    openPetCtFusion: vi.fn(),
    openKeySlice: vi.fn<ReturnType<typeof useKeySliceNavigation>['openKeySlice']>(),
    openSeriesView: vi.fn(),
    selectSeries: vi.fn((seriesId: string) => {
      selectedSeriesId.value = seriesId
    }),
    selectedSeriesId,
    seriesList,
    setActiveOperation: vi.fn((operation: string) => {
      mockViewer.activeOperation.value = operation
    }),
    setActiveViewportKey: vi.fn(),
    setViewerStage: vi.fn(),
    showStatusToast: vi.fn(),
    statusToast: ref<{ id: number; message: string; tone: string } | null>(null),
    dismissStatusToast: vi.fn(),
    viewUnavailableNotice: ref(null),
    dismissViewUnavailableNotice: vi.fn(),
    triggerViewAction: vi.fn(),
    __setActiveTab: (tab: ViewerTabItem | null) => {
      activeTabValue.value = tab
    }
  }
}

function mountShell(renderNumeric = false) {
  return mount(MobileWorkspaceApp, {
    global: {
      stubs: {
        Teleport: true,
        AppIcon: { props: ['name', 'size'], template: '<span class="app-icon-stub" :data-size="size">{{ name }}</span>' },
        MtfCurveDialog: {
          name: 'MtfCurveDialog',
          props: ['isOpen', 'mtfItem'],
          emits: ['close'],
          template: '<div v-if="isOpen" data-testid="mobile-mtf-dialog"></div>'
        },
        VolumeRenderConfigPanel: {
          props: ['config'],
          emits: ['close', 'configChange'],
          template: '<div data-testid="mobile-volume-config-panel"><button data-testid="mobile-volume-config-change" @click="$emit(\'configChange\', config)">Config</button></div>'
        },
        SurfaceRenderConfigPanel: {
          props: ['config'],
          emits: ['close', 'configChange'],
          template: '<div data-testid="mobile-surface-config-panel"><button data-testid="mobile-surface-config-change" @click="$emit(\'configChange\', config)">Config</button></div>'
        },
        WorkspaceExportNameDialog: {
          props: ['copy', 'error', 'extension', 'format', 'modelValue'],
          emits: ['cancel', 'confirm', 'update:modelValue', 'update:inputRef'],
          template: '<div data-testid="mobile-export-name-dialog"></div>'
        },
        WorkspaceExportNotice: {
          props: ['copy', 'notice'],
          emits: ['close', 'openLocation'],
          template: '<div data-testid="mobile-export-notice"></div>'
        },
        ViewportCrosshairOverlay: true,
        ViewportScaleBarOverlay: true,
        MobileCompareStackViewport: renderNumeric ? MobileCompareStackViewport : {
          name: 'MobileCompareStackViewport',
          emits: ['activeViewportChange'],
          template: '<div data-testid="mobile-compare-stub"><button data-testid="stub-compare-b" @click="$emit(\'activeViewportChange\', \'compare-b\')">B</button></div>'
        },
        MobileMprViewport: {
          name: 'MobileMprViewport',
          emits: ['projectionFrame', 'activeViewportChange', 'mprSegmentationConfigChange', 'mprSegmentationModeChange'],
          template: '<div class="mobile-mpr-stub"><button data-testid="stub-mpr-cor" @click="$emit(\'activeViewportChange\', \'mpr-cor\')">COR</button><button data-testid="stub-mpr-seg-mode" @click="$emit(\'mprSegmentationModeChange\', \'segmentation:threshold\', \'mpr-ax\')">Seg</button></div>'
        },
        MobilePetCtFusionViewport: {
          name: 'MobilePetCtFusionViewport',
          emits: ['activeViewportChange', 'fusionRegistrationDrag'],
          template: '<div data-testid="mobile-fusion-stub"><button data-testid="stub-fusion-pet" @click="$emit(\'activeViewportChange\', \'fusion-pet-ax\')">PET</button><button data-testid="stub-fusion-drag" @click="$emit(\'fusionRegistrationDrag\', { viewportKey: \'fusion-overlay-ax\', phase: \'move\', subOpType: \'translate\', deltaX: 3, deltaY: 4 })">Drag</button></div>'
        },
        MprSegmentationPanel: {
          name: 'MprSegmentationPanel',
          props: {
            config: { type: Object, required: true },
            isProcessing: Boolean,
            embedded: Boolean,
            mobile: Boolean
          },
          emits: ['close', 'configChange', 'modeChange', 'automatic'],
          template: '<div data-testid="mobile-segmentation-panel" :data-embedded="embedded ? \'true\' : \'false\'" :data-mobile="mobile ? \'true\' : \'false\'"><button data-testid="mobile-segmentation-config-change" @click="$emit(\'configChange\', config, \'local\')">Config</button><button data-testid="mobile-segmentation-mode-change" @click="$emit(\'modeChange\', \'segmentation:voi\', \'mpr-cor\')">Mode</button><button data-testid="mobile-segmentation-automatic" @click="$emit(\'automatic\')">Automatic</button></div>'
        },
        MobileSettingsOverlay: {
          name: 'MobileSettingsOverlay',
          props: ['isOpen'],
          emits: ['close', 'orientationLockRequest'],
          template: '<div v-if="isOpen" data-testid="mobile-settings-overlay"><button data-testid="mobile-settings-close-stub" @click="$emit(\'close\')">Close</button><button data-testid="mobile-settings-landscape-stub" @click="$emit(\'orientationLockRequest\', \'landscape\')">Landscape</button></div>'
        },
        PacsBrowserDialog: {
          name: 'PacsBrowserDialog',
          props: ['isOpen', 'loadedSeriesList'],
          emits: ['close', 'seriesLoaded'],
          template: '<div v-if="isOpen" data-testid="mobile-pacs-dialog"><button data-testid="mobile-pacs-load-stub" @click="$emit(\'seriesLoaded\', { seriesList: [{ seriesId: \'series-pacs\', seriesDescription: \'PACS CT\', modality: \'CT\', instanceCount: 3, isImageSeries: true }] })">Load PACS</button></div>'
        },
        MobileStackViewport: renderNumeric ? MobileStackViewport : { name: 'MobileStackViewport', template: '<div class="mobile-stack-stub" />' },
        MobileVolumeViewport: {
          emits: ['activeViewportChange', 'volumeOrientationSelect'],
          template: '<div class="mobile-volume-stub" data-testid="mobile-volume-stub"><button data-testid="stub-volume-active" @click="$emit(\'activeViewportChange\', \'volume\')">Volume</button><button data-testid="stub-volume-orientation" @click="$emit(\'volumeOrientationSelect\', \'P\')">P</button></div>'
        }
      }
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockLocale.value = 'zh-CN'
  mockLocalAiTarget.value = null
  installLocalStorageMock()
  window.localStorage.clear()
  mockViewer = createMockViewer()
  getBackendStatusMock.mockResolvedValue({ origin: 'http://backend.test', ready: true, starting: false, error: null })
})

afterEach(() => {
  panes.splice(0).forEach(detach => detach())
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('MobileWorkspaceShell', () => {
  it.each([['zh-CN', '取值', '点按或滑动取值'], ['en-US', 'Probe', 'Tap or drag to probe']])(
    'offers touch probe in More and restores the selected measurement on exit (%s)', async (locale, label, hint) => {
      mockLocale.value = locale
      mockViewer.__setActiveTab(createStackTab())
      panes.push(registerPresentedExportPane({
        matches: (id, key) => id === 'view-1' && key === 'single',
        readIdentity: () => ({ mode: 'numeric', dataVersion: keyVersion, frameId: 'a' }),
        read: () => null, readNumericCorners: () => null
      }))
      const wrapper = mountShell()
      const click = (id: string) => wrapper.get(`[data-testid="mobile-${id}"]`).trigger('click')
      try {
        await click('tool-measure')
        await click('tool-measure-rect')
        await click('inline-tool-back')
        expect(mockViewer.activeOperation.value).toBe('measure:rect')
        await click('more-button')
        expect(wrapper.get('[data-testid="mobile-tool-probe"]').text()).toContain(label)
        await click('tool-probe')
        expect(mockViewer.activeOperation.value).toBe(`${STACK_OPERATION_PREFIX}probe`)
        expect(wrapper.get('[data-testid="mobile-probe-value"]').text()).toBe(hint)
        expect(mockViewer.handleHoverViewportChange).toHaveBeenCalledWith({ viewportKey: 'single', x: null, y: null, probe: null })
        await click('probe-exit')
        expect(mockViewer.activeOperation.value).toBe('measure:rect')
        expect(wrapper.find('[data-testid="mobile-probe-value"]').exists()).toBe(false)
        await click('more-button')
        await click('tool-probe')
        await click('tool-pan')
        expect(mockViewer.activeOperation.value).toBe(`${STACK_OPERATION_PREFIX}pan`)
        expect(wrapper.find('[data-testid="mobile-probe-value"]').exists()).toBe(false)
      } finally { wrapper.unmount() }
    }
  )

  it.each([createVolumeTab(), createFusionTab()])('does not offer a single-layer probe in $viewType', async tab => {
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      expect(wrapper.find('[data-testid="mobile-tool-probe"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('holds a touch value on lift but not after a second finger, resize, stale reply or A → B → A change', async () => {
    const frameId = ref('a')
    const checked = ref(true)
    panes.push(registerPresentedExportPane({
      matches: (id, key) => id === 'view-1' && key === 'single',
      readIdentity: () => ({ mode: 'remote', dataVersion: keyVersion, frameId: frameId.value, supportsFrameCheck: checked.value }),
      probePoint: (x, y) => ({ x: x / 100, y: y / 100 }),
      read: () => null, readNumericCorners: () => null
    }))
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    const pane = wrapper.get('.mobile-stack-stub').element
    pane.classList.add('viewer-viewport')
    pane.setAttribute('data-viewport-key', 'single')
    const touch = (type: string, id = 1) => pane.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
      pointerId: id, pointerType: 'touch', button: 0, isPrimary: id === 1, clientX: 20, clientY: 70
    }))
    const output = () => wrapper.get('[data-testid="mobile-probe-value"]').text()
    const marker = () => wrapper.find('[data-testid="mobile-probe-point"]')
    const start = () => {
      touch('pointerdown')
      const point = mockViewer.handleHoverViewportChange.mock.calls.at(-1)![0]
      expect(point).toMatchObject({ viewportKey: 'single', x: .2, y: .7, probe: { viewId: 'view-1' } })
      return point.probe.accept
    }
    try {
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-tool-probe"]').trigger('click')
      const reply = { viewId: 'view-1', frameId: 'a', dataVersion: keyVersion, row: 7, col: 2,
        displayText: 'X:2 Y:7 -55 HU', pixelValue: -55 }
      const accept = start()
      touch('pointerup')
      await nextTick()
      expect(marker().exists()).toBe(false)
      accept(reply)
      await nextTick()
      expect(output()).toBe(reply.displayText)
      expect(marker().attributes('aria-hidden')).toBe('true')
      expect(marker().attributes('style')).toContain('left: 20px')
      expect(marker().attributes('style')).toContain('top: 70px')
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      expect(output()).not.toContain('HU')
      expect(marker().exists()).toBe(false)
      for (const interrupt of [
        () => touch('pointercancel'), () => touch('pointerdown', 2),
        () => { frameId.value = 'b'; frameId.value = 'a' },
        () => { mockViewer.connectionState.value = 'disconnected'; mockViewer.connectionState.value = 'connected' },
        () => document.dispatchEvent(new Event('visibilitychange'))
      ]) {
        const delayed = start()
        interrupt()
        delayed(reply)
        await nextTick()
        expect(output()).not.toContain('HU')
        expect(marker().exists()).toBe(false)
      }
      for (const invalid of [{ pixelValue: null }, { pixelValue: Infinity }, { stale: true }, { frameId: 'b' }]) {
        start()({ ...reply, ...invalid })
        await nextTick()
        expect(output()).toBe('无可用读数')
        expect(marker().exists()).toBe(false)
      }
      mockViewer.handleHoverViewportChange.mockClear()
      checked.value = false
      touch('pointerdown')
      expect(mockViewer.handleHoverViewportChange).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="mobile-probe-exit"]').trigger('click')
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      expect(wrapper.get('[data-testid="mobile-tool-probe"]').attributes('disabled')).toBeDefined()
    } finally { wrapper.unmount() }
  })

  it('waits for the first open to mount optional dialogs and keeps an active PACS session on close', async () => {
    const wrapper = mountShell()
    try {
      await flushPromises()
      for (const name of ['MobileSettingsOverlay', 'PacsBrowserDialog', 'MtfCurveDialog']) {
        expect(wrapper.findComponent({ name }).exists(), name).toBe(false)
      }

      await wrapper.get('[data-testid="mobile-settings-button"]').trigger('click')
      await flushPromises()
      const settings = wrapper.getComponent({ name: 'MobileSettingsOverlay' }).vm
      await wrapper.get('[data-testid="mobile-settings-close-stub"]').trigger('click')
      expect(wrapper.getComponent({ name: 'MobileSettingsOverlay' }).vm === settings).toBe(true)
      expect(wrapper.findComponent({ name: 'PacsBrowserDialog' }).exists()).toBe(false)

      await wrapper.get('[data-testid="mobile-open-pacs"]').trigger('click')
      await flushPromises()
      const pacs = wrapper.getComponent({ name: 'PacsBrowserDialog' })
      expect(pacs.props('isOpen')).toBe(true)
      pacs.vm.$emit('close')
      await nextTick()
      expect(pacs.props('isOpen')).toBe(false)
      await wrapper.get('[data-testid="mobile-open-pacs"]').trigger('click')
      await flushPromises()
      expect(wrapper.getComponent({ name: 'PacsBrowserDialog' }).vm === pacs.vm).toBe(true)
      expect(pacs.props('isOpen')).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows a shared validation warning on the phone without exposing desktop paths or keeping a stale listener', async () => {
    const wrapper = mountShell()
    const warn = () => window.dispatchEvent(new CustomEvent('dicomvision:status-toast', { detail: {
      message: 'Check source', tone: 'error', filePath: '/synthetic/example', detail: '/other/location', durationMs: 6000
    } }))
    mockViewer.showStatusToast.mockClear()
    warn()
    expect(mockViewer.showStatusToast).toHaveBeenCalledExactlyOnceWith('Check source', 'error', { durationMs: 6000 })
    wrapper.unmount()
    warn()
    expect(mockViewer.showStatusToast).toHaveBeenCalledTimes(1)
  })

  describe('numeric Stack under slow transfers', () => {
    const viewId = 'mobile-slow'
    function setup(viewType: 'Stack' | 'PET' = 'Stack', compare = false, renderNumeric = false) {
      vi.useFakeTimers()
      const post = vi.spyOn(api, 'post').mockImplementation(() => new Promise(() => {}))
      const view = acceptSlice({
        protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f2', dataVersion: keyVersion, byteOrder: 'little',
        geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4,
          unit: viewType === 'PET' ? 'source' : 'HU', monochrome1: false }],
        metadata: { viewType, seriesId: 'series-1', sourceSopInstanceUid: '2.25.3', sourceFrameNumber: 1, numericNavigationGeneration: 0, slice_info: { current: 2, total: 9 } }
      }, new Float32Array([2]).buffer)!
      mockViewer.seriesList.value = ['series-1', 'series-2'].map(seriesId => createSeries({ seriesId, dataVersion: keyVersion, instanceCount: 9 }))
      mockViewer.selectedSeriesId.value = 'series-1'
      mockViewer.__setActiveTab(compare
        ? createCompareTab('series-2', 'series-1', {
            compareImages: { 'compare-a': 'slice:other:f0', 'compare-b': view.source },
            compareViewIds: { 'compare-a': 'other', 'compare-b': viewId },
            compareSliceLabels: { 'compare-a': '1 / 9', 'compare-b': '3 / 9' }
          })
        : createStackTab('series-1', { viewType, viewId, imageSrc: view.source, sliceLabel: '3 / 9' }))
      mockViewer.handleViewportWheel.mockImplementation(({ deltaY }) =>
        applyLocalSliceOperation({ viewId, opType: 'scroll', delta: deltaY }))
      return { wrapper: mountShell(renderNumeric), post }
    }
    afterEach(() => {
      clearSliceViewports()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    })
    it.each(['Stack', 'PET'] as const)('only saves a %s favorite after the active series has painted', async viewType => {
      mockCanvasPaint()
      const { wrapper } = setup(viewType, false, true)
      try {
        const star = () => wrapper.get<HTMLButtonElement>('[data-testid="mobile-toggle-star"]')
        const saved = () => JSON.parse(window.localStorage.getItem(starKey('series-2')) ?? 'null')
        await star().trigger('click')
        expect(saved()).toBeNull()
        expect(window.localStorage.getItem(starKey('series-1'))).toBeNull()
        await vi.advanceTimersByTimeAsync(50)
        expect(star().element.disabled).toBe(false)
        const first = getSliceViewport(viewId)!.frame.header
        const next = acceptSlice({
          ...first, viewId: 'second', frameId: 'f5',
          metadata: { ...first.metadata, seriesId: 'series-2', sourceSopInstanceUid: '2.25.6', slice_info: { current: 5, total: 9 } }
        }, new Float32Array([5]).buffer)!
        mockViewer.__setActiveTab(createStackTab('series-2', { viewType, viewId: 'second', imageSrc: next.source, sliceLabel: '6 / 9' }))
        await nextTick()
        expect(star().element.disabled).toBe(true)
        await star().trigger('click')
        expect(saved()).toBeNull()
        expect(window.localStorage.getItem(starKey('series-1'))).toBeNull()
        await vi.advanceTimersByTimeAsync(50)
        postApiMock.mockResolvedValueOnce(sliceIdentity('series-2', 5))
        await star().trigger('click')
        await flushPromises()
        expect(postApiMock).toHaveBeenCalledWith('GetSliceIdentityApiV1DicomSliceIdentityPost', {
          seriesId: 'series-2', index: 5, expectedDataVersion: keyVersion
        }, expect.anything())
        expect(saved()).toEqual([{ sliceIndex: 5 }])
      } finally { wrapper.unmount() }
    })

    it.each(['Stack', 'PET', 'Compare'] as const)('keeps the %s label and thumb on the painted plane between delivery and draw', async kind => {
      const compare = kind === 'Compare'
      const viewType = compare ? 'Stack' : kind
      const draw = mockCanvasPaint()
      const { wrapper } = setup(viewType, compare, true)
      try {
        if (compare) wrapper.getComponent(MobileCompareStackViewport).vm.$emit('activeViewportChange', 'compare-b')
        const position = () => [
          wrapper.get('.mobile-shell__slice-copy strong').text(),
          wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element.value
        ]
        await vi.advanceTimersByTimeAsync(50)
        expect(draw).toHaveBeenCalled()
        expect(position()).toEqual(['3 / 9', '3'])
        const header = getSliceViewport(viewId)!.frame.header
        applyLocalSliceOperation({ viewId, opType: 'scroll', delta: 4 })
        await vi.advanceTimersByTimeAsync(200)
        const draws = draw.mock.calls.length
        const next = acceptSlice({
          ...header, generation: 1, frameId: 'f6',
          metadata: { ...header.metadata, sourceSopInstanceUid: '2.25.7', numericNavigationGeneration: 1, slice_info: { current: 6, total: 9 } }
        }, new Float32Array([6]).buffer)!
        mockViewer.__setActiveTab(compare
          ? createCompareTab('series-2', 'series-1', {
              compareImages: { 'compare-a': 'slice:other:f0', 'compare-b': next.source },
              compareViewIds: { 'compare-a': 'other', 'compare-b': viewId },
              compareSliceLabels: { 'compare-a': '1 / 9', 'compare-b': '7 / 9' }
            })
          : createStackTab('series-1', { viewType, viewId, imageSrc: next.source, sliceLabel: '7 / 9' }))
        await nextTick()
        expect(draw).toHaveBeenCalledTimes(draws)
        expect(position()).toEqual(['3 / 9', '3'])
        if (compare) expect(wrapper.findAll('.mobile-compare-viewport__slice')[1].text()).toBe('3 / 9')
        if (!compare) {
          postApiMock.mockResolvedValueOnce(sliceIdentity('series-1', 2))
          await wrapper.get('[data-testid="mobile-toggle-star"]').trigger('click')
          await flushPromises()
          expect(JSON.parse(window.localStorage.getItem(starKey('series-1'))!)).toEqual([{ sliceIndex: 2 }])
        }
        await vi.advanceTimersByTimeAsync(40)
        expect(draw).toHaveBeenCalledTimes(draws + 1)
        expect(position()).toEqual(['7 / 9', '7'])
        if (compare) expect(wrapper.findAll('.mobile-compare-viewport__slice')[1].text()).toBe('7 / 9')
        if (!compare) expect(wrapper.get('[data-testid="mobile-toggle-star"]').attributes('aria-pressed')).toBe('false')
      } finally {
        wrapper.unmount()
        vi.unstubAllGlobals()
      }
    })

    it('keeps a dragged thumb at its cached destination between delivery and draw', async () => {
      mockCanvasPaint()
      const { wrapper, post } = setup('Stack', false, true)
      try {
        await vi.advanceTimersByTimeAsync(50)
        const header = getSliceViewport(viewId)!.frame.header
        const next = acceptSlice({
          ...header, frameId: 'f6', metadata: { ...header.metadata, slice_info: { current: 6, total: 9 } }
        }, new Float32Array([6]).buffer)!
        mockViewer.__setActiveTab(createStackTab('series-1', { viewId, imageSrc: next.source, sliceLabel: '7 / 9' }))
        await vi.advanceTimersByTimeAsync(50)
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        const label = () => wrapper.get('.mobile-shell__slice-copy strong').text()
        expect([slider.element.value, label()]).toEqual(['7', '7 / 9'])
        await slider.trigger('pointerdown')
        slider.element.value = '3'
        await slider.trigger('input')
        await slider.trigger('pointerup')
        const cached = getSliceViewport(viewId)!
        expect(cached.frame.header.metadata.slice_info?.current).toBe(2)
        expect(post).not.toHaveBeenCalled()
        mockViewer.__setActiveTab(createStackTab('series-1', { viewId, imageSrc: cached.source, sliceLabel: '3 / 9' }))
        await nextTick()
        expect([slider.element.value, label()]).toEqual(['3', '7 / 9'])
        expect(slider.attributes('aria-valuetext')).toBe('Loading 3 / 9, showing 7')
        await vi.advanceTimersByTimeAsync(50)
        expect([slider.element.value, label()]).toEqual(['3', '3 / 9'])
        expect(slider.attributes('aria-valuetext')).toBeUndefined()
      } finally {
        wrapper.unmount()
        vi.unstubAllGlobals()
      }
    })

    it.each([
      'held', 'held-change', 'moved', 'moved-change', 'queued-change', 'fast-queued'
    ])('keeps a canvas step when it takes over the range (%s)', async action => {
      const queued = action.includes('queued')
      const moved = action.startsWith('moved')
      const { wrapper, post } = setup()
      try {
        post.mockImplementation((_url, body) => {
          const { generation, requestId, sliceIndex } = body as { generation: number; requestId: string; sliceIndex: number }
          const frame = getSliceViewport(viewId)!.frame.header
          const header = {
            ...frame, generation, requestId, frameId: 'f' + sliceIndex,
            metadata: { ...frame.metadata, slice_info: { current: sliceIndex, total: 9 } }
          }
          const bytes = new TextEncoder().encode(JSON.stringify(header))
          const data = new ArrayBuffer(bytes.length + 8)
          new DataView(data).setUint32(0, bytes.length, true)
          new Uint8Array(data, 4).set(bytes)
          new DataView(data).setFloat32(bytes.length + 4, sliceIndex, true)
          return new Promise(resolve => setTimeout(() => resolve({ data }), action === 'fast-queued' ? 22 : 220))
        })
        const wheel = () => mockViewer.handleViewportWheel({ viewportKey: 'single', exact: true, deltaY: 1 })
        wheel()
        await vi.advanceTimersByTimeAsync(240)
        const view = getSliceViewport(viewId)!
        expect(view.frame.header.metadata.slice_info?.current).toBe(3)
        mockViewer.__setActiveTab(createStackTab('series-1', { viewId, imageSrc: view.source, sliceLabel: '4 / 9' }))
        await nextTick()
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        await slider.trigger('pointerdown')
        if (moved || queued) {
          slider.element.value = '7'
          await slider.trigger('input')
          if (moved) await vi.advanceTimersByTimeAsync(35)
          expect(getSliceViewport(viewId)?.requestedIndex).toBe(moved ? 6 : 3)
          expect(post).toHaveBeenCalledOnce()
        }
        wheel()
        if (action.includes('change') || queued) {
          await slider.trigger('pointerup')
          await slider.trigger('change')
        } else {
          await slider.trigger('pointercancel')
        }
        await vi.advanceTimersByTimeAsync(500)
        expect(getSliceViewport(viewId)?.frame.header.metadata.slice_info?.current).toBe(moved ? 7 : 4)
        expect(post).toHaveBeenCalledTimes(2)
        expect(post.mock.calls[1][2]?.signal?.aborted).toBe(false)
      } finally {
        wrapper.unmount()
      }
    })

    it.each(['Stack', 'PET', 'Compare'] as const)('ignores a stale range commit after a %s canvas step', async type => {
      const { wrapper, post } = setup(type === 'PET' ? 'PET' : 'Stack', type === 'Compare')
      try {
        if (type === 'Compare') await wrapper.get('[data-testid="stub-compare-b"]').trigger('click')
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        await slider.trigger('pointerdown')
        slider.element.value = '7'
        await slider.trigger('input')
        applyLocalSliceOperation({ viewId, opType: 'scroll', delta: 1 })
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(3)
        // The native control can commit before Vue has unmounted the range.
        slider.element.dispatchEvent(new Event('pointerup'))
        slider.element.dispatchEvent(new Event('change'))
        await vi.advanceTimersByTimeAsync(200)
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(3)
        expect(post).toHaveBeenCalledOnce()
        expect(post.mock.calls[0][2]?.signal?.aborted).toBe(false)
      } finally { wrapper.unmount() }
    })

    it.each([false, true])('shows the confirmed label, targets an absolute position and restores a failed jump (Compare %s)', async compare => {
      const { wrapper, post } = setup('Stack', compare)
      try {
        if (compare) await wrapper.get('[data-testid="stub-compare-b"]').trigger('click')
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        applyLocalSliceOperation({ viewId, opType: 'scroll', delta: 1 })
        await vi.advanceTimersByTimeAsync(60)
        post.mockRejectedValueOnce(new Error('offline'))
        slider.element.value = '7'
        await slider.trigger('input')
        await slider.trigger('pointerup')
        expect(wrapper.get('.mobile-shell__slice-copy strong').text()).toBe('3 / 9')
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(6)
        expect(slider.element.value).toBe('7')
        expect(slider.attributes('aria-valuetext')).toBe('Loading 7 / 9, showing 3')
        if (compare) {
          expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({
            viewportKey: 'compare-b', deltaY: 3, exact: true, compareSlice: 7
          })
        }
        await vi.advanceTimersByTimeAsync(200)
        expect(slider.element.value).toBe('3')
        expect(slider.attributes('aria-valuetext')).toBeUndefined()
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(2)
      } finally { wrapper.unmount() }
    })
    it.each([false, true])('forwards a repeated Compare target only once so a linked pane can catch up (input %s)', async input => {
      const { wrapper } = setup('PET', true)
      try {
        await wrapper.get('[data-testid="stub-compare-b"]').trigger('click')
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        slider.element.value = '3'
        await slider.trigger('pointerdown')
        if (input) await slider.trigger('input')
        await slider.trigger('pointerup')
        if (input) await slider.trigger('change')
        expect(mockViewer.handleViewportWheel).toHaveBeenCalledExactlyOnceWith({
          viewportKey: 'compare-b', deltaY: 0, exact: true, compareSlice: 3
        })
        expect(wrapper.find('[data-testid="mobile-slice-play"]').exists()).toBe(false)
      } finally { wrapper.unmount() }
    })
    it('does not retry a linked Compare jump after an aborted touch', async () => {
      const { wrapper } = setup('Stack', true)
      try {
        await wrapper.get('[data-testid="stub-compare-b"]').trigger('click')
        const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
        await slider.trigger('pointerdown')
        await slider.trigger('pointercancel')
        expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
      } finally { wrapper.unmount() }
    })
    it.each(['Stack', 'PET'] as const)('waits for the outstanding %s step and cancels it on pause', async type => {
      const { wrapper, post } = setup(type)
      try {
        const play = wrapper.get('[data-testid="mobile-slice-play"]')
        await play.trigger('click')
        await vi.advanceTimersByTimeAsync(900)
        expect(post).toHaveBeenCalledOnce()
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(3)
        await play.trigger('click')
        expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true)
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(2)
      } finally { wrapper.unmount() }
    })
    it('leaves a manual target in flight when the player is stopped', async () => {
      const { wrapper, post } = setup()
      try {
        await wrapper.get('[data-testid="mobile-slice-play"]').trigger('click')
        await vi.advanceTimersByTimeAsync(260)
        applyLocalSliceOperation({ viewId, opType: 'scroll', delta: 3 })
        await vi.advanceTimersByTimeAsync(900)
        expect(getSliceViewport(viewId)?.requestedIndex).toBe(6)
        expect(post).toHaveBeenCalledTimes(2)
      } finally { wrapper.unmount() }
      expect(post.mock.calls[1][2]?.signal?.aborted).toBe(false)
    })
  })

  it.each([['zh-CN', '预览 PNG'], ['en-US', 'Preview PNG']])('routes explicit PNG preview for the active pane (%s)', async (locale, label) => {
    mockLocale.value = locale
    mockViewer.__setActiveTab(createMprTab())
    const original = workspaceExport.useWorkspaceViewExport
    const handleExportCurrentView = vi.fn()
    const spy = vi.spyOn(workspaceExport, 'useWorkspaceViewExport').mockImplementation(options => ({
      ...original(options), handleExportCurrentView
    }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="stub-mpr-cor"]').trigger('click')
      const openExport = async () => {
        await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
        await wrapper.get('[data-testid="mobile-sheet-tab-export"]').trigger('click')
      }
      await openExport()
      const preview = wrapper.get('[data-testid="mobile-export-preview-png"]')
      expect(preview.get('strong').text()).toBe(label)
      await preview.trigger('click')
      expect(handleExportCurrentView).toHaveBeenLastCalledWith('png', 'mpr-cor', true)
      await openExport()
      await wrapper.findAll('[data-testid="mobile-export-format"]').find(row => row.get('strong').text() === 'PNG')!.trigger('click')
      expect(handleExportCurrentView).toHaveBeenLastCalledWith('png', 'mpr-cor')
    } finally {
      wrapper.unmount()
      spy.mockRestore()
    }
  })

  it.each([
    ['web-upload', ['mobile-load-files', 'mobile-load-local', 'mobile-open-pacs', 'mobile-load-demo']],
    ['server-sample', ['mobile-load-demo', 'mobile-load-files', 'mobile-load-local', 'mobile-open-pacs']]
  ] as const)('puts the configured source first in the %s mobile reading order', (mode, order) => {
    const runtime = mockMobileRuntime
    try {
      runtime.source = mode
      const wrapper = mountShell()
      const actions = wrapper.findAll('.mobile-shell__source-action')
      expect(actions.map(button => button.attributes('data-testid'))).toEqual(order)
      expect(actions.filter(button => button.classes('mobile-shell__source-action--primary'))).toEqual([actions[0]])
      expect(wrapper.get('[data-testid="mobile-home-locale"]').text()).toContain('English')
      wrapper.unmount()
    } finally {
      runtime.source = 'web-upload'
    }
  })

  it.each([['zh-CN', 'en-US'], ['en-US', 'zh-CN']])('allows switching from %s on a phone before sending any images', async (origin, target) => {
    mockLocale.value = origin
    const wrapper = mountShell()
    const choice = wrapper.get('[data-testid="mobile-home-locale"]')
    expect(choice.attributes('lang')).toBe(target)
    await choice.trigger('click')
    expect(mockMobileRuntime.chooseLanguage).toHaveBeenCalledWith(target, { markInitialSelection: true })
    expect(chooseFolderMock).not.toHaveBeenCalled()
    expect(postApiMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not show the hosted demo registration on a local web deployment', () => {
    vi.stubEnv('VITE_WEB_ICP_LABEL', '')
    const wrapper = mountShell()
    expect(wrapper.find('.mobile-shell__icp-footer').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows a configured site label only on the empty mobile home', async () => {
    vi.stubEnv('VITE_WEB_ICP_LABEL', '  Example site  ')
    const wrapper = mountShell()
    expect(wrapper.get('.mobile-shell__icp-footer a').text()).toBe('Example site')
    mockViewer.seriesList.value = [createSeries()]
    await nextTick()
    expect(wrapper.find('.mobile-shell__icp-footer').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders demo, local file, and PACS entries before any Stack tab is open', () => {
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-brand-title"]').text()).toContain('DicomVision')
    expect(wrapper.find('[data-testid="mobile-title-series-button"]').exists()).toBe(false)
    expect(wrapper.find('.mobile-shell__eyebrow').exists()).toBe(false)
    expect(wrapper.find('.mobile-shell__empty-title').text()).toBe('打开影像')
    expect(wrapper.find('[data-testid="mobile-load-demo"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-load-local"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-open-pacs"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-open-pacs"]').attributes('disabled')).toBeUndefined()
  })

  it.each(['picker', 'status', 'reply', 'failure', 'open'])(
    'retires the previous workspace during %s without changing the new one',
    async step => {
      let release!: () => void
      const delayed = new Promise<void>(resolve => { release = resolve })
      const row = createSeries()
      const api = { origin: 'http://previous.test', ready: true, starting: false, error: null }
      const file = new File(['synthetic'], 'file.dcm')
      const choice = { kind: 'files', files: [{ file, relativePath: file.name }] }
      if (step === 'picker') chooseFolderMock.mockReturnValueOnce(delayed.then(() => choice))
      if (step === 'status') getBackendStatusMock.mockReturnValueOnce(delayed.then(() => api))
      if (step === 'reply' || step === 'failure') postApiMock.mockImplementationOnce(async () => {
        await delayed
        if (step === 'failure') throw new Error('retired')
        return { seriesList: [row] }
      })
      if (step === 'open') {
        postApiMock.mockResolvedValueOnce({ seriesList: [row] })
        mockViewer.applyLoadedDicomSeries.mockReturnValueOnce(delayed.then(() => [row]))
      }
      const wrapper = mountShell()
      try {
        const action = step === 'picker' ? 'mobile-load-files' : 'mobile-load-demo'
        await wrapper.get('[data-testid="' + action + '"]').trigger('click')
        await flushPromises()
        if (step === 'picker') expect(chooseFolderMock).toHaveBeenCalledOnce()
        else if (step === 'status') expect(getBackendStatusMock).toHaveBeenCalledOnce()
        else if (step === 'open') expect(mockViewer.applyLoadedDicomSeries).toHaveBeenCalledOnce()
        else expect(postApiMock).toHaveBeenCalledOnce()

        // Leave the workspace and return before the pending promise resumes.
        mockViewer.workspaceEpoch.value += 2
        mockViewer.seriesList.value = [createSeries({ seriesDescription: 'Another source' })]
        mockViewer.showStatusToast.mockClear()
        release()
        await flushPromises()
        expect(setApiBaseURLMock).not.toHaveBeenCalledWith('http://previous.test/api/v1')
        expect(mockViewer.applyLoadedDicomSeries).toHaveBeenCalledTimes(step === 'open' ? 1 : 0)
        expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
        expect(mockViewer.showStatusToast).not.toHaveBeenCalled()
        expect(wrapper.find('[data-testid="web-upload-review"]').exists()).toBe(false)
        expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
      } finally {
        release()
        wrapper.unmount()
      }
    }
  )

  it('loads the server sample and opens the first series as Stack without hanging protocol', async () => {
    vi.stubEnv('VITE_MOBILE_SAMPLE_MODE', 'server-sample')
    const series = createSeries()
    postApiMock.mockResolvedValue({ seriesList: [series] })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
    await flushPromises()

    expect(setApiBaseURLMock).toHaveBeenCalledWith('http://backend.test/api/v1')
    expect(postApiMock).toHaveBeenCalledWith('LoadSampleFolderApiV1DicomLoadSamplePost', undefined)
    expect(mockViewer.applyLoadedDicomSeries).toHaveBeenCalledWith(
      { seriesList: [series] },
      { openFirstSeriesView: false, selectLoadedSeries: true }
    )
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
  })

  it('defaults mobile demo loading to the server sample instead of a dev local path', async () => {
    vi.stubEnv('VITE_MOBILE_SAMPLE_MODE', '')
    vi.stubEnv('VITE_MOBILE_DEV_SAMPLE_DICOM_PATH', 'D:/test/sample')
    const series = createSeries()
    postApiMock.mockResolvedValue({ seriesList: [series] })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
    await flushPromises()

    expect(postApiMock).toHaveBeenCalledWith('LoadSampleFolderApiV1DicomLoadSamplePost', undefined)
    expect(postApiMock).not.toHaveBeenCalledWith('LoadFolderApiV1DicomLoadFolderPost', {
      folderPath: 'D:/test/sample'
    })
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
  })

  it('opens the first loaded PET series with the PET display defaults on mobile', async () => {
    vi.stubEnv('VITE_MOBILE_SAMPLE_MODE', 'server-sample')
    const series = createSeries({ modality: 'PT', seriesId: 'pet-series', seriesDescription: 'PET Demo' })
    postApiMock.mockResolvedValue({ seriesList: [series] })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
    await flushPromises()

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('pet-series', 'PET', { useHangingProtocol: false })
  })

  it('loads the configured local dev sample path directly in local-path mode', async () => {
    vi.stubEnv('VITE_MOBILE_SAMPLE_MODE', 'local-path')
    vi.stubEnv('VITE_MOBILE_DEV_SAMPLE_DICOM_PATH', 'D:/test/sample')
    const series = createSeries()
    postApiMock.mockResolvedValueOnce({ seriesList: [series] })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
    await flushPromises()

    expect(postApiMock).toHaveBeenCalledTimes(1)
    expect(postApiMock).toHaveBeenCalledWith('LoadFolderApiV1DicomLoadFolderPost', {
      folderPath: 'D:/test/sample'
    })
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
  })

  it.each([false, true])('clears a failed mobile load on retry without hiding another alert (replaced: %s)', async replaced => {
    const file = new File(['dicom'], 'image.dcm')
    chooseFolderMock.mockResolvedValue({ kind: 'files', files: [{ file, relativePath: 'image.dcm' }] })
    const series = createSeries()
    postDicomUploadMock.mockRejectedValueOnce(new Error('lost reply')).mockResolvedValueOnce({ seriesList: [series] })
    mockViewer.showStatusToast.mockImplementation((message: string, tone: string) => {
      mockViewer.statusToast.value = { id: 1, message, tone }
    })
    mockViewer.dismissStatusToast.mockImplementation(() => { mockViewer.statusToast.value = null })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      if (replaced) mockViewer.statusToast.value = { id: 2, message: 'Separate warning', tone: 'warning' }
      mockViewer.seriesList.value = [series]
      return [series]
    })
    const wrapper = mountShell()
    const load = wrapper.get('[data-testid="mobile-load-local"]')
    await load.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await flushPromises()
    expect(mockViewer.statusToast.value?.tone).toBe('error')
    await load.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await flushPromises()
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
    if (replaced) expect(mockViewer.statusToast.value?.message).toBe('Separate warning')
    else expect(mockViewer.statusToast.value).toBeNull()
  })

  it.each([true, false])('loads a local folder with upload protection when needed, protected=%s', async protect => {
    const file = new File(['dicom'], 'image.dcm', { type: 'application/dicom' })
    const series = createSeries()
    const groups = [{ seriesIds: ['00000000-0000-4000-9000-000000000001'], viewIds: [], hasLocalEdits: true }]
    if (protect) mockViewer.getUploadViewGroups.mockReturnValue(groups)
    chooseFolderMock.mockResolvedValue({
      kind: 'files',
      files: [{ file, relativePath: 'image.dcm' }]
    })
    postDicomUploadMock.mockResolvedValue({ seriesList: [series] })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-local"]').trigger('click')
    await flushPromises()

    expect(chooseFolderMock).toHaveBeenCalledWith('folder')
    expect(postDicomUploadMock).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="web-upload-origin"]').text()).toBe('http://backend.test')
    expect(mockViewer.getUploadViewGroups).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await flushPromises()
    expect(postDicomUploadMock).toHaveBeenCalledWith(
      [{ file, relativePath: 'image.dcm' }],
      expect.objectContaining({ baseURL: 'http://backend.test/api/v1', signal: expect.any(AbortSignal) }),
      expect.any(Function),
      ...(protect ? [undefined, groups] : [])
    )
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
  })

  it('lets a mobile reader cancel a file pick before sending any file or relative path', async () => {
    const file = new File(['dicom'], 'private-name.dcm')
    chooseFolderMock.mockResolvedValue({ kind: 'files', files: [{ file, relativePath: 'patient/private-name.dcm' }] })
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-load-files"]').trigger('click')
    await flushPromises()
    expect(chooseFolderMock).toHaveBeenCalledWith('files')
    expect(wrapper.get('[data-testid="web-upload-review"]').text()).not.toContain('private-name')
    await wrapper.get('[data-testid="web-upload-cancel"]').trigger('click')
    await flushPromises()
    expect(postDicomUploadMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="web-upload-review"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-load-files"]').attributes('disabled')).toBeUndefined()
  })

  it('opens PACS from the mobile entry and opens loaded PACS series as Stack', async () => {
    const series = createSeries({ seriesId: 'series-pacs', seriesDescription: 'PACS CT' })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = [series]
      return [series]
    })

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-open-pacs"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="mobile-pacs-load-stub"]').trigger('click')
    await flushPromises()

    expect(mockViewer.applyLoadedDicomSeries).toHaveBeenCalledWith(
      { seriesList: [{ seriesId: 'series-pacs', seriesDescription: 'PACS CT', modality: 'CT', instanceCount: 3, isImageSeries: true }] },
      { openFirstSeriesView: false, selectLoadedSeries: true }
    )
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-pacs', 'Stack', { useHangingProtocol: false })
  })

  it('reports a demo failure without copying a request error to the console or toast', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cause = Object.assign(new Error('synthetic-hidden-path'), { config: { headers: { marker: 'synthetic-hidden-header' } } })
    postApiMock.mockRejectedValueOnce(cause)
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
      await flushPromises()
      expect(mockViewer.showStatusToast).toHaveBeenCalledWith(expect.stringMatching(/示例影像加载失败|Failed to load demo images/), 'error')
      expect(JSON.stringify(mockViewer.showStatusToast.mock.calls)).not.toContain('synthetic-hidden')
      expect(log).not.toHaveBeenCalledWith(cause)
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-hidden')
    } finally {
      wrapper.unmount()
      log.mockRestore()
    }
  })

  it('keeps a reader-opened series sheet when the initial image finishes loading', async () => {
    const rows = [createSeries()]
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    postApiMock.mockResolvedValueOnce({ seriesList: rows })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = rows
      mockViewer.selectedSeriesId.value = rows[0].seriesId
      return rows
    })
    mockViewer.openSeriesView.mockImplementationOnce(async () => {
      mockViewer.__setActiveTab(createStackTab(rows[0].seriesId))
      await ready
    })
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
      await flushPromises()
      await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
      expect(wrapper.find('[data-testid="mobile-open-mpr"]').exists()).toBe(true)
      finish()
      await flushPromises()
      expect(wrapper.find('[data-testid="mobile-open-mpr"]').exists()).toBe(true)
    } finally { finish(); wrapper.unmount() }
  })

  it.each(['3D', 'MPR', '4D', 'CompareStack', 'PETCTFusion'] as const)(
    'retains the reader’s %s controls, overlays and chosen pane while the first frame settles',
    async viewType => {
      const fusion = viewType === 'PETCTFusion'
      const compare = viewType === 'CompareStack'
      const seriesId = fusion ? 'ct-series' : 'series-1'
      mockViewer.seriesList.value = [
        createSeries({ seriesId, studyInstanceUid: '1.2.5', ...(viewType === '4D' ? { isFourDSeries: true, fourDPhaseCount: 4 } : {}) }),
        ...(compare || fusion ? [createSeries({ seriesId: fusion ? 'pet-series' : 'series-2', modality: fusion ? 'PT' : 'CT', studyInstanceUid: '1.2.5' })] : [])
      ]
      mockViewer.selectedSeriesId.value = seriesId
      mockViewer.__setActiveTab(createStackTab(seriesId))
      let finish!: () => void
      const ready = new Promise<void>(resolve => { finish = resolve })
      const tab = viewType === '3D' ? createVolumeTab() : viewType === '4D' ? createFourDTab()
        : fusion ? createFusionTab() : compare ? createCompareTab() : createMprTab()
      const pending = fusion ? mockViewer.openPetCtFusion : compare ? mockViewer.openSeriesCompare : mockViewer.openSeriesView
      pending.mockImplementationOnce(async () => {
        mockViewer.__setActiveTab(tab)
        await ready
      })
      const wrapper = mountShell()
      const click = (id: string) => wrapper.get('[data-testid="' + id + '"]').trigger('click')
      try {
        await click('mobile-title-series-button')
        await click('mobile-open-' + (fusion ? 'petct-fusion' : compare ? 'compare' : viewType.toLowerCase()))
        if (compare) await click('mobile-compare-target')
        await flushPromises()
        expect(pending).toHaveBeenCalledOnce()
        if (viewType === '3D') {
          await click('mobile-tool-volumeClip')
          expect(wrapper.find('[data-testid="mobile-volume-clip-footer"]').exists()).toBe(true)
        } else {
          await click(fusion ? 'stub-fusion-pet' : compare ? 'stub-compare-b' : 'stub-mpr-cor')
          await click('mobile-tool-zoom')
          await click('mobile-more-button')
          await click('mobile-sheet-tab-display')
          await click('mobile-display-cornerInfo')
          expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'displayOverlay', overlay: 'cornerInfo', enabled: false })
        }
        const operation = mockViewer.activeOperation.value
        mockViewer.triggerViewAction.mockClear()
        finish()
        await flushPromises()
        expect(mockViewer.activeOperation.value).toEqual(operation)
        expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
        if (viewType === '3D') {
          expect(wrapper.find('[data-testid="mobile-volume-clip-footer"]').exists()).toBe(true)
        } else {
          expect(mockViewer.setActiveViewportKey).toHaveBeenLastCalledWith(fusion ? 'fusion-pet-ax' : compare ? 'compare-b' : 'mpr-cor')
          expect(wrapper.find('[data-testid="mobile-display-cornerInfo"]').exists()).toBe(true)
        }
      } finally { finish(); wrapper.unmount() }
    }
  )

  it('initializes a same-kind tab once on activation and ignores an earlier open after switching away', async () => {
    mockViewer.seriesList.value = [createSeries(), createSeries({ seriesId: 'series-2' })]
    mockViewer.selectedSeriesId.value = 'series-2'
    mockViewer.__setActiveTab(createStackTab())
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    mockViewer.openSeriesView.mockImplementationOnce(async () => {
      mockViewer.__setActiveTab(createStackTab('series-2', { key: 'second-stack' }))
      await ready
    })
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-tool-zoom"]').trigger('click')
      await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-open-stack"]').trigger('click')
      await flushPromises()
      expect(mockViewer.activeOperation.value).toBe(STACK_OPERATION_PREFIX + VIEW_OPERATION_TYPES.scroll)
      mockViewer.__setActiveTab(createVolumeTab())
      await flushPromises()
      await wrapper.get('[data-testid="mobile-tool-volumeClip"]').trigger('click')
      const operation = mockViewer.activeOperation.value
      mockViewer.triggerViewAction.mockClear()
      finish()
      await flushPromises()
      expect(mockViewer.activeOperation.value).toBe(operation)
      expect(wrapper.find('[data-testid="mobile-volume-clip-footer"]').exists()).toBe(true)
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    } finally { finish(); wrapper.unmount() }
  })

  it('allows a requested favorite when selecting its series immediately activates a cached tab', async () => {
    seedStar()
    paintRemote(1)
    mockViewer.seriesList.value = [createSeries({ instanceCount: 9, dataVersion: keyVersion }), createSeries({ seriesId: 'series-2' })]
    mockViewer.selectedSeriesId.value = 'series-2'
    mockViewer.__setActiveTab(createStackTab('series-2', { key: 'second-stack', sliceLabel: '8 / 9' }))
    mockViewer.selectSeries.mockImplementationOnce(seriesId => {
      mockViewer.selectedSeriesId.value = seriesId
      mockViewer.__setActiveTab(createStackTab(seriesId, { sliceLabel: '2 / 9' }))
    })
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')
      await wrapper.get('[data-testid="mobile-open-favorite-slice"]').trigger('click')
      await flushPromises()
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 3, exact: true })
    } finally { wrapper.unmount() }
  })

  it.each([false, true])('ignores a late favorite after switching away (returned: %s)', async returned => {
    seedStar()
    paintRemote(0)
    mockViewer.seriesList.value = [createSeries({ instanceCount: 9, dataVersion: keyVersion }), createSeries({ seriesId: 'series-2' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '1 / 9' }))
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    mockViewer.openSeriesView.mockImplementationOnce(() => ready)
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')
      await wrapper.get('[data-testid="mobile-open-favorite-slice"]').trigger('click')
      await flushPromises()
      expect(mockViewer.openSeriesView).toHaveBeenCalledOnce()
      mockViewer.__setActiveTab(createStackTab('series-2', { key: 'second-stack', sliceLabel: '8 / 9' }))
      await flushPromises()
      if (returned) {
        mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '2 / 9' }))
        await flushPromises()
      }
      finish()
      await flushPromises()
      expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
    } finally { finish(); wrapper.unmount() }
  })

  it.each(['single', 'multiple', 'not opened', 'different image', 'error'])('shows the picker only when still needed after loading: %s', async mode => {
    const series = createSeries()
    const rows = mode === 'multiple' ? [series, createSeries({ seriesId: 'second' })] : [series]
    postApiMock.mockResolvedValueOnce({ seriesList: rows })
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = rows
      return rows
    })
    mockViewer.openSeriesView.mockImplementationOnce(async () => {
      if (mode === 'error') throw new Error('not open')
      if (mode !== 'not opened') mockViewer.__setActiveTab(createStackTab(mode === 'different image' ? 'older' : series.seriesId))
    })
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-load-demo"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(mode !== 'single')
    } finally { wrapper.unmount() }
  })

  it.each([null, 'series-pacs'])('applies PACS changes and opens only an explicitly selected target (%s)', async seriesId => {
    const rows = [createSeries({ seriesId: 'other' }), createSeries({ seriesId: 'series-pacs' })]
    mockViewer.applyLoadedDicomSeries.mockImplementation(async () => {
      mockViewer.seriesList.value = rows
      return rows
    })
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-open-pacs"]').trigger('click')
      await flushPromises()
      wrapper.getComponent({ name: 'PacsBrowserDialog' }).vm.$emit('seriesLoaded', { seriesId, seriesList: rows })
      await flushPromises()
      if (seriesId) expect(mockViewer.openSeriesView).toHaveBeenCalledWith(seriesId, 'Stack', { useHangingProtocol: false })
      else expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
      expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('keeps local folder and PACS load actions fixed in the loaded series sheet', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())
    chooseFolderMock.mockResolvedValue(null)

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.findAll('.mobile-shell__series-row')).toHaveLength(1)
    expect(wrapper.find('.mobile-shell__series-footer').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-series-load-local"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-series-open-pacs"]').exists()).toBe(true)
    expect(wrapper.find('.mobile-shell__sheet-content [data-testid="mobile-series-load-local"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-series-load-local"]').trigger('click')
    await flushPromises()
    expect(chooseFolderMock).toHaveBeenCalledWith('folder')

    await wrapper.get('[data-testid="mobile-series-open-pacs"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="mobile-pacs-dialog"]').exists()).toBe(true)
  })

  it('toggles mobile series actions without changing the image, including when no view is open', async () => {
    mockViewer.seriesList.value = [createSeries({ seriesId: 'series-1', seriesDescription: 'Primary CT' })]
    mockViewer.selectedSeriesId.value = ''
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const button = wrapper.get('button[data-testid="mobile-series-selector"]')
    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(button.text()).toContain('Primary CT')
    expect(wrapper.find('[data-testid="mobile-open-stack"]').exists()).toBe(false)
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(wrapper.get('[data-testid="mobile-open-stack"]').element.parentElement?.closest('button')).toBeNull()
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="mobile-open-stack"]').exists()).toBe(false)
    expect(mockViewer.selectSeries).not.toHaveBeenCalled()
    expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
  })

  it('uses list positions when distinct descriptions have the same reading title', async () => {
    const a = createSeries({ seriesId: 'first', seriesDescription: 'Before', patientName: 'Example' })
    const b = { ...a, seriesId: 'second', seriesDescription: 'After', instanceCount: 48 }
    mockViewer.seriesList.value = [a, b]
    mockViewer.selectedSeriesId.value = a.seriesId
    mockViewer.__setActiveTab(createStackTab(b.seriesId))
    const wrapper = mountShell()
    const heading = wrapper.get('[data-testid="mobile-title-series-button"]')
    expect(heading.text()).toContain('[2] Example')
    await heading.trigger('click')
    const titles = () => wrapper.findAll('.mobile-shell__series-title').map(row => row.text())
    expect(titles()).toEqual(['[1] Before', '[2] After'])
    mockViewer.seriesList.value = [b]
    await nextTick()
    expect(heading.text()).not.toContain('[2]')
    expect(titles()).toEqual(['After'])
  })

  it('keeps the active and starred mobile source tied to the list when rows are reordered', async () => {
    const a = createSeries({ seriesId: 'first', seriesDescription: 'Scan', instanceCount: 7, patientName: 'Example' })
    const b = { ...a, seriesId: 'second', dataVersion: keyVersion }
    seedStar('second')
    paintRemote(0, 7)
    mockViewer.seriesList.value = [a, b]
    mockViewer.selectedSeriesId.value = a.seriesId
    mockViewer.__setActiveTab(createStackTab(b.seriesId, { title: 'Example · 2D', sliceLabel: '1 / 7' }))
    const wrapper = mountShell()
    const current = () => wrapper.get('.mobile-shell__title').text()
    expect(current()).toBe('[2] Example · 2D')
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')
    const favorite = () => wrapper.get('[data-testid="mobile-open-favorite-slice"]')
    expect(favorite().text()).toContain('[2] Scan')
    mockViewer.seriesList.value = [b, a]
    await flushPromises()
    expect(current()).toBe('[1] Example · 2D')
    expect(favorite().text()).toContain('[1] Scan')
    await favorite().trigger('click')
    await flushPromises()
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('second', 'Stack', { useHangingProtocol: false })
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 4, exact: true })
  })

  it.each(['zh-CN', 'en-US'])('does not replace an unnamed or missing mobile title with a source ID (%s)', async locale => {
    mockLocale.value = locale
    const seriesId = 'stored-key-only'
    const uid = '1.2.840.999.222'
    const row = createSeries({ seriesId, seriesDescription: ' ', seriesInstanceUid: uid })
    mockViewer.seriesList.value = [row]
    mockViewer.selectedSeriesId.value = seriesId
    mockViewer.__setActiveTab(createStackTab(seriesId, { seriesTitle: uid, title: `${uid} · 2D` }))
    const wrapper = mountShell()
    const heading = wrapper.get('[data-testid="mobile-title-series-button"]')
    expect(heading.text()).toContain(locale === 'zh-CN' ? '未命名序列' : 'Unnamed Series')
    expect(heading.text()).not.toContain(uid)
    await heading.trigger('click')
    await wrapper.get('[data-testid="mobile-open-stack"]').trigger('click')
    await flushPromises()
    mockViewer.seriesList.value = [createSeries({ seriesId: 'other' })]
    await heading.trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-history"]').trigger('click')
    const history = wrapper.get('[data-testid="mobile-open-history-record"]')
    expect(history.attributes('disabled')).toBeDefined()
    for (const label of [history.text(), heading.text()]) {
      expect(label).not.toContain(uid)
      expect(label).not.toContain(seriesId)
      expect(label).toContain(locale === 'zh-CN' ? '序列不可用' : 'Series unavailable')
    }
  })

  it('numbers duplicate mobile comparison panes and shows the actual focused source', async () => {
    const first = createSeries({ seriesId: 'series-1', seriesDescription: 'Repeat' })
    const second = { ...first, seriesId: 'series-2' }
    mockViewer.seriesList.value = [first, second]
    mockViewer.__setActiveTab(createCompareTab(first.seriesId, second.seriesId, {
      compareSeriesTitles: { 'compare-a': 'Repeat', 'compare-b': 'Repeat' },
      title: 'Repeat vs Repeat · 2D Compare'
    }))
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    const wrapper = mountShell(true)
    try {
      await flushPromises()
      const title = wrapper.get('[data-testid="mobile-title-series-button"]')
      const panes = () => wrapper.findAll('.mobile-compare-viewport__title').map(el => el.text())
      expect(panes()).toEqual(['[1] Repeat', '[2] Repeat'])
      expect(title.text()).toContain('[1] Repeat')
      wrapper.getComponent(MobileCompareStackViewport).vm.$emit('activeViewportChange', 'compare-b')
      await nextTick()
      expect(title.text()).toContain('[2] Repeat')
      mockViewer.seriesList.value = [second, first]
      await nextTick()
      expect(panes()).toEqual(['[2] Repeat', '[1] Repeat'])
      expect(title.text()).toContain('[1] Repeat')
      expect(mockViewer.activeTab.value?.compareSeriesIds?.['compare-b']).toBe(second.seriesId)
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('identifies identical mobile series by list position without binding controls to that position', async () => {
    const a = createSeries({ seriesId: 'first', seriesDescription: 'Scan', instanceCount: 9 })
    const b = { ...a, seriesId: 'second' }
    const other = { ...a, seriesId: 'other', instanceCount: 10 }
    mockViewer.seriesList.value = [a, other, b]
    mockViewer.selectedSeriesId.value = a.seriesId
    mockViewer.__setActiveTab(createMprTab(a.seriesId))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const rows = () => wrapper.findAll('[data-testid="mobile-series-selector"]')
    const titles = () => rows().map(row => row.get('.mobile-shell__series-title').text())
    // Instance count is visible in this list, but not in the reading title.
    expect(titles()).toEqual(['[1] Scan', '[2] Scan', '[3] Scan'])
    await rows()[2].trigger('click')
    mockViewer.seriesList.value = [other, b, a]
    await flushPromises()
    expect(titles()).toEqual(['[1] Scan', '[2] Scan', '[3] Scan'])
    expect(rows()[1].attributes('aria-expanded')).toBe('true')
    mockViewer.seriesList.value = [other, { ...b, seriesDescription: 'New label' }, a]
    await flushPromises()
    expect(titles()).toEqual(['[1] Scan', 'New label', '[3] Scan'])
    await wrapper.get('[data-testid="mobile-open-stack"]').trigger('click')
    await flushPromises()
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('second', 'Stack', { useHangingProtocol: false })
  })

  it('keeps the active image unchanged when selecting a series row without choosing a view', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'series-1', seriesDescription: 'Primary CT' }),
      createSeries({ seriesId: 'series-2', seriesDescription: 'Follow-up CT' })
    ]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1'))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    mockViewer.selectSeries.mockClear()
    mockViewer.openSeriesView.mockClear()

    const [first, second] = wrapper.findAll('[data-testid="mobile-series-selector"]')
    expect(first.attributes('aria-expanded')).toBe('true')
    await first.trigger('click')
    expect(first.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="mobile-open-stack"]').exists()).toBe(false)
    await second.trigger('click')
    expect(second.attributes('aria-expanded')).toBe('true')
    await flushPromises()

    expect(mockViewer.selectSeries).not.toHaveBeenCalled()
    expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-series"]').classes()).toContain('mobile-shell__sheet-tab--active')
    expect(wrapper.findAll('.mobile-shell__series-row')[1].classes()).toContain('mobile-shell__series-row--active')
    expect(wrapper.findAll('.mobile-shell__series-row')[1].get('[data-testid="mobile-open-stack"]').attributes('data-active')).toBe('false')

    await wrapper.findAll('.mobile-shell__series-row')[1].get('[data-testid="mobile-open-stack"]').trigger('click')
    await flushPromises()

    expect(mockViewer.selectSeries).toHaveBeenCalledWith('series-2')
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-2', 'Stack', { useHangingProtocol: false })
  })

  it('records recently opened mobile views and lets users reopen or delete them', async () => {
    mockViewer.seriesList.value = [createSeries({ seriesId: 'series-1', seriesDescription: 'Primary CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { seriesTitle: 'Primary CT', title: 'Primary CT' }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-history"]').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-open-stack"]').trigger('click')
    await flushPromises()

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })

    mockViewer.openSeriesView.mockClear()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-history"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-history-summary"]').text()).toContain('1')
    expect(wrapper.get('[data-testid="mobile-history-record"]').text()).toContain('Primary CT')
    expect(wrapper.get('[data-testid="mobile-history-record"]').text()).toContain('2D')

    await wrapper.get('[data-testid="mobile-open-history-record"]').trigger('click')
    await flushPromises()

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })

    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-history"]').trigger('click')
    await wrapper.get('[data-testid="mobile-remove-history-record"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-history-empty"]').exists()).toBe(true)
  })

  it('switches bottom toolbar tools through stack operations', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-window"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-tool-zoom"]').exists()).toBe(true)
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.window}`)
  })

  it('exposes zoom as a direct toolbar operation across mobile image views', async () => {
    const cases: Array<{ tab: ViewerTabItem; series: FolderSeriesItem[] }> = [
      { tab: createStackTab(), series: [createSeries()] },
      { tab: createPetTab(), series: [createSeries({ modality: 'PT', seriesId: 'pet-series' })] },
      { tab: createMprTab(), series: [createSeries()] },
      { tab: createFourDTab(), series: [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })] },
      { tab: createFusionTab(), series: [createSeries({ seriesId: 'ct-series', modality: 'CT' }), createSeries({ seriesId: 'pet-series', modality: 'PT' })] },
      { tab: createVolumeTab(), series: [createSeries()] }
    ]

    for (const item of cases) {
      mockViewer.seriesList.value = item.series
      mockViewer.selectedSeriesId.value = item.tab.seriesId
      mockViewer.__setActiveTab(item.tab)
      mockViewer.setActiveOperation.mockClear()

      const wrapper = mountShell()
      await wrapper.get('[data-testid="mobile-tool-zoom"]').trigger('click')

      expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.zoom}`)
      wrapper.unmount()
    }
  })

  it('opens PET from the selected PET series 2D action', async () => {
    mockViewer.seriesList.value = [createSeries({ modality: 'PT', seriesId: 'pet-series', seriesDescription: 'PET Demo' })]
    mockViewer.selectedSeriesId.value = 'pet-series'
    mockViewer.__setActiveTab(createPetTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-open-pet"]').text()).toBe('2D')
    await wrapper.get('[data-testid="mobile-open-pet"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('pet-series', 'PET', { useHangingProtocol: false })
  })

  it.each([{ patientGroupId: null }, { patientGroupId: 'other' }, { studyInstanceUid: '' }, { studyInstanceUid: '2.3.4' }])(
    'does not suggest another study or a conflicting issuer for mobile fusion %j', async patch => {
      const ct = createSeries({ seriesId: 'ct', patientGroupId: 'owner', studyInstanceUid: '1.2.3', patientId: 'UNKNOWN', accessionNumber: 'same' })
      const pet = createSeries({ ...ct, seriesId: 'pt', modality: 'PT', ...patch })
      mockViewer.seriesList.value = [ct, pet]
      mockViewer.selectedSeriesId.value = 'ct'
      mockViewer.__setActiveTab(createStackTab('ct'))
      const wrapper = mountShell()
      await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
      expect(wrapper.find('[data-testid="mobile-open-petct-fusion"]').exists()).toBe(false)
      expect(mockViewer.openPetCtFusion).not.toHaveBeenCalled()
    }
  )

  it('auto-opens PET/CT fusion when a selected series has one compatible pair', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'ct-series', modality: 'CT', studyInstanceUid: '1.2.3' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT', studyInstanceUid: '1.2.3' })
    ]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createStackTab('ct-series'))

    mockViewer.openPetCtFusion.mockImplementationOnce(async () => {
      mockViewer.__setActiveTab(createFusionTab())
    })
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-petct-fusion"]').trigger('click')

    expect(mockViewer.openPetCtFusion).toHaveBeenCalledWith('ct-series', 'pet-series', expect.any(Function))
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('fusion-overlay-ax')
  })

  it('rolls back a rejected remote stack target without applying it to other views', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 5' }))
    const wrapper = mountShell()
    const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
    const jump = async (target: string) => {
      slider.element.value = target
      await slider.trigger('input')
      await slider.trigger('pointerup')
    }
    await jump('4')
    sliceRuntime.rollbackRemoteStackNavigation('other')
    await nextTick()
    expect(slider.element.value).toBe('4')
    expect(wrapper.get('.mobile-shell__slice-copy strong').text()).toBe('3 / 5')
    sliceRuntime.rollbackRemoteStackNavigation('view-1')
    await nextTick()
    expect(slider.element.value).toBe('3')
    await jump('5')
    expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'single', deltaY: 2, exact: true })
  })

  it('uses the slice slider to emit relative Stack scroll deltas', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))

    const wrapper = mountShell()
    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '7'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 4, exact: true })
  })

  it.each(['input and change', 'change only'])('accepts the first pointer-free %s in one task', async (kind) => {
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))
    const wrapper = mountShell()
    const range = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element
    range.value = '7'
    if (kind === 'input and change') range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(range.value).toBe('7')
    range.dispatchEvent(new Event('change', { bubbles: true }))
    expect(range.value).toBe('7')
    await nextTick()
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 4, exact: true })
    expect(range.value).toBe('7')
  })

  it.each(['other', 'round trip'])('ignores input from an invalidated range during a synchronous %s selection', async (kind) => {
    const first = createStackTab('series-1', { sliceLabel: '3 / 9' })
    mockViewer.__setActiveTab(first)
    const wrapper = mountShell()
    const range = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element
    mockViewer.__setActiveTab(createStackTab('series-2', { key: 's2', viewId: 'view-2', sliceLabel: '2 / 9' }))
    if (kind === 'round trip') mockViewer.__setActiveTab(first)
    // The old native control may dispatch before Vue has replaced the element.
    range.value = '7'
    range.dispatchEvent(new Event('change'))
    await nextTick()
    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
    const current = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element
    expect(current.value).toBe(kind === 'round trip' ? '3' : '2')
    current.value = '6'
    current.dispatchEvent(new Event('change'))
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({
      viewportKey: 'single', deltaY: kind === 'round trip' ? 3 : 4, exact: true
    })
  })

  it.each(['MPR', '4D'])('keeps the displayed %s layer separate from the requested layer and resets the range on disconnect', async type => {
    mockViewer.__setActiveTab(type === '4D' ? createFourDTab() : createMprTab())
    const wrapper = mountShell()
    try {
      const range = () => wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      const old = range().element
      old.value = '7'
      old.dispatchEvent(new Event('change'))
      await nextTick()
      const receipt = type === '4D' ? { onFourDScrollRejected: expect.any(Function) } : {}
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledExactlyOnceWith({ viewportKey: 'mpr-ax', deltaY: 5, exact: true, ...receipt })
      expect(wrapper.get('.mobile-shell__slice-copy strong').text()).toBe('2 / 8')
      expect(old.value).toBe('7')
      expect(old.getAttribute('aria-valuetext')).toBe('Loading 7 / 8, showing 2')
      mockViewer.connectionState.value = 'disconnected'
      await nextTick()
      expect(range().element.disabled).toBe(true)
      expect(range().element.value).toBe('2')
      expect(wrapper.get<HTMLButtonElement>('[data-testid="mobile-slice-play"]').element.disabled).toBe(true)
      if (type === '4D') {
        expect(wrapper.get<HTMLInputElement>('[data-testid="mobile-four-d-phase-range"]').element.disabled).toBe(true)
        expect(wrapper.get<HTMLButtonElement>('[data-testid="mobile-four-d-phase-play"]').element.disabled).toBe(true)
      }
      mockViewer.connectionState.value = 'connected'
      await nextTick()
      old.value = '6'
      old.dispatchEvent(new Event('change'))
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
      expect(range().element.disabled).toBe(false)
      range().element.value = '3'
      await range().trigger('change')
      expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'mpr-ax', deltaY: 1, exact: true, ...receipt })
    } finally { wrapper.unmount() }
  })

  it.each(['before', 'after'])('rejects an unconfirmed 4D step %s release and retries from the displayed layer', async when => {
    vi.useFakeTimers()
    mockViewer.__setActiveTab(createFourDTab())
    const wrapper = mountShell()
    try {
      const range = () => wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      const input = range().element
      input.value = '7'
      await range().trigger('input')
      await vi.advanceTimersByTimeAsync(40)
      if (when === 'after') await range().trigger('pointerup')
      const step = mockViewer.handleViewportWheel.mock.calls[0][0]
      expect(step.deltaY).toBe(5)
      step.onFourDScrollRejected()
      await nextTick()
      expect(range().element.value).toBe('2')
      expect(range().attributes('aria-valuetext')).toBeUndefined()
      input.dispatchEvent(new Event('pointerup'))
      input.dispatchEvent(new Event('change'))
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
      range().element.value = '3'
      await range().trigger('change')
      expect(mockViewer.handleViewportWheel.mock.lastCall![0].deltaY).toBe(1)
    } finally { wrapper.unmount() }
  })

  it.each(['MPR', '4D'])('continues the same %s drag from the last confirmed slice after rejection', async type => {
    vi.useFakeTimers()
    mockViewer.__setActiveTab(type === '4D' ? createFourDTab() : createMprTab())
    const wrapper = mountShell()
    try {
      const input = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      const receipt = type === 'MPR' ? mockViewer.readings.scroll(mockViewer.activeTab.value!, 'mpr-ax') : null
      await input.trigger('pointerdown')
      input.element.value = '7'
      await input.trigger('input')
      await vi.advanceTimersByTimeAsync(40)
      if (receipt) receipt(false)
      else mockViewer.handleViewportWheel.mock.calls[0][0].onFourDScrollRejected()
      await nextTick()
      expect(input.element.value).toBe('2')
      input.element.value = '5'
      await input.trigger('input')
      await input.trigger('pointerup')
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(2)
      expect(mockViewer.handleViewportWheel.mock.lastCall![0].deltaY).toBe(3)
    } finally { wrapper.unmount() }
  })

  it('ignores delayed 4D rejection after changing phase even when returning to the same view', async () => {
    const original = createFourDTab()
    mockViewer.__setActiveTab(original)
    const wrapper = mountShell()
    try {
      const range = () => wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      range().element.value = '7'
      await range().trigger('change')
      const old = mockViewer.handleViewportWheel.mock.calls[0][0]
      mockViewer.__setActiveTab(createFourDTab('series-1', { fourDPhaseIndex: 2, viewportViewIds: { 'mpr-ax': 'other-ax' } }))
      mockViewer.__setActiveTab(original)
      await nextTick()
      range().element.value = '6'
      await range().trigger('change')
      old.onFourDScrollRejected()
      await nextTick()
      expect(range().element.value).toBe('6')
      expect(mockViewer.showStatusToast).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it.each(['before', 'after'])('returns the MPR range to the painted plane when rejection arrives %s release', async when => {
    mockViewer.__setActiveTab(createMprTab())
    const wrapper = mountShell()
    try {
      const range = () => wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      const receipt = mockViewer.readings.scroll(mockViewer.activeTab.value!, 'mpr-ax')!
      const input = range().element
      input.value = '7'
      await range().trigger('input')
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (when === 'after') await range().trigger('pointerup')
      expect(input.value).toBe('7')
      receipt(false)
      await nextTick()
      input.dispatchEvent(new Event('pointerup'))
      input.dispatchEvent(new Event('change'))
      expect(range().element.value).toBe('2')
      expect(range().attributes('aria-valuetext')).toBeUndefined()
      range().element.value = '3'
      await range().trigger('change')
      expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'mpr-ax', deltaY: 1, exact: true })
    } finally { wrapper.unmount() }
  })

  it('does not replay an unfinished mobile range drag after the page is hidden', async () => {
    vi.useFakeTimers()
    mockViewer.__setActiveTab(createMprTab())
    const wrapper = mountShell()
    try {
      const old = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element
      old.dispatchEvent(new Event('pointerdown'))
      old.value = '7'
      old.dispatchEvent(new Event('input'))
      window.dispatchEvent(new Event('pagehide'))
      window.dispatchEvent(new Event('pageshow'))
      old.dispatchEvent(new Event('change'))
      await vi.advanceTimersByTimeAsync(60)
      expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
      expect(wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element.value).toBe('2')
    } finally { wrapper.unmount() }
  })

  it('keeps slice slider deltas based on local draft values and flushes continuous input once', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', {
      viewportSliceLabels: {
        'mpr-ax': '2 / 8',
        'mpr-cor': '4 / 12',
        'mpr-sag': '6 / 10'
      }
    }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-mpr-plane-mpr-cor"]').trigger('click')
    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '7'
    await slider.trigger('input')
    ;(slider.element as HTMLInputElement).value = '8'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'mpr-cor', deltaY: 4, exact: true })
    expect((slider.element as HTMLInputElement).value).toBe('8')
  })

  it.each([
    ['single', 'MobileStackViewport', () => createStackTab()],
    ['compare-a', 'MobileCompareStackViewport', () => createCompareTab()],
    ['mpr-ax', 'MobileMprViewport', () => createMprTab()],
    ['fusion-overlay-ax', 'MobilePetCtFusionViewport', () => createFusionTab()]
  ] as const)('gives a remote canvas step priority over the old range in %s', async (viewportKey, name, create) => {
    vi.useFakeTimers()
    mockViewer.__setActiveTab(create())
    const wrapper = mountShell()
    try {
      const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      const previous = slider.element.value
      await slider.trigger('pointerdown')
      slider.element.value = '7'
      await slider.trigger('input')
      const movement = { viewportKey, deltaY: 1, exact: true }
      wrapper.getComponent({ name }).vm.$emit('viewportWheel', movement)
      slider.element.dispatchEvent(new Event('pointerup'))
      slider.element.dispatchEvent(new Event('change'))
      await vi.advanceTimersByTimeAsync(100)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledExactlyOnceWith(movement)
      expect(wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element.value).toBe(previous)
    } finally { wrapper.unmount() }
  })

  it('keeps the remote range when a canvas wheel controls zoom', async () => {
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    try {
      const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      await slider.trigger('pointerdown')
      slider.element.value = '7'
      await slider.trigger('input')
      const zoom = { viewportKey: 'single', deltaY: 120, ctrlKey: true }
      wrapper.getComponent({ name: 'MobileStackViewport' }).vm.$emit('viewportWheel', zoom)
      await slider.trigger('pointerup')
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(2)
      expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'single', deltaY: 6, exact: true })
    } finally { wrapper.unmount() }
  })

  it('returns the thumb to the displayed value when input and cancel arrive together', async () => {
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    const input = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]').element
    input.dispatchEvent(new Event('pointerdown'))
    input.value = '6'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new Event('pointercancel'))
    await nextTick()
    expect(input.value).toBe('1')
    input.dispatchEvent(new Event('change'))
    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
  })

  it.each(['cancel', 'tab', 'replacement', 'round trip', 'close'])('discards queued slice input on %s', async (reason) => {
    const first = createStackTab()
    mockViewer.__setActiveTab(first)
    const wrapper = mountShell()
    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    const input = slider.element as HTMLInputElement
    const callbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => callbacks.push(fn))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { delete callbacks[id - 1] })
    try {
      await slider.trigger('pointerdown')
      input.value = '5'
      await slider.trigger('input')
      expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
      if (reason === 'cancel') {
        await slider.trigger('pointercancel')
        await slider.trigger('pointerup')
        expect(input.value).toBe('1')
      } else if (reason === 'close') {
        wrapper.unmount()
      } else {
        mockViewer.__setActiveTab(createStackTab('series-2', {
          key: reason === 'replacement' ? first.key : 'other',
          viewId: 'view-2', sliceLabel: '3 / 24'
        }))
        if (reason === 'round trip') mockViewer.__setActiveTab(first)
        await nextTick()
        if (reason !== 'round trip') input.dispatchEvent(new Event('change'))
      }
      callbacks.forEach(fn => fn(0))
      expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
      if (reason !== 'close') {
        const current = wrapper.get('[data-testid="mobile-slice-range"]')
        const fresh = reason === 'tab' || reason === 'replacement'
        expect((current.element as HTMLInputElement).value).toBe(fresh ? '3' : '1')
        ;(current.element as HTMLInputElement).value = '7'
        await current.trigger('change')
        expect(mockViewer.handleViewportWheel).toHaveBeenCalledExactlyOnceWith({ viewportKey: 'single', deltaY: fresh ? 4 : 6, exact: true })
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('switches the Window toolbar tool directly', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-window"]').trigger('click')

    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.window}`)
  })

  it('opens focused sheets and offers appropriate actions for images and report series', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'series-1', isImageSeries: true }),
      createSeries({ seriesId: 'sr-1', modality: 'SR', seriesDescription: 'Report', isImageSeries: false })
    ]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    expect(wrapper.get('.mobile-shell__sheet').classes()).toContain('mobile-shell__sheet--presentation-menu')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-history"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-sheet-tab-series"]').text()).toContain('series')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-window"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-display"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-compare"]').exists()).toBe(false)
    expect(wrapper.find('.mobile-shell__sheet-subtitle').exists()).toBe(false)
    expect(wrapper.find('.mobile-shell__window-system-list').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-sheet-tab-display"]').trigger('click')
    expect(wrapper.get('.mobile-shell__sheet').classes()).toContain('mobile-shell__sheet--presentation-menu')
    expect(wrapper.find('[data-testid="mobile-display-cornerInfo"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-display-pseudocolorBar"]').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const rows = wrapper.findAll('.mobile-shell__series-row')
    expect(rows).toHaveLength(2)
    const report = rows.find(row => row.text().includes('Report'))!
    await report.get('[data-testid="mobile-series-selector"]').trigger('click')
    expect(report.find('[data-testid="mobile-series-open-tag"]').exists()).toBe(true)
    expect(report.find('[data-testid="mobile-open-compare"]').exists()).toBe(false)
  })

  it('offers every measurement mode from the mobile measurement sheet', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-measure"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-inline-tool-panel"]').classes()).toContain('mobile-shell__inline-tool-panel--icon-only')
    expect(mockViewer.setActiveOperation.mock.calls.map(([operation]) => operation)).toContain('measure:line')
    expect(wrapper.get('[data-testid="mobile-tool-measure-line"]').classes()).toContain('mobile-shell__inline-tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-measure-line"]').attributes('aria-label')).toBeTruthy()
    expect(wrapper.get('[data-testid="mobile-tool-measure-line"]').attributes('title')).toBe(wrapper.get('[data-testid="mobile-tool-measure-line"]').attributes('aria-label'))
    expect(wrapper.findAll('.mobile-shell__inline-tool--active')).toHaveLength(1)
    expect(wrapper.findAll('.mobile-shell__tool--active')).toHaveLength(1)
    expect(wrapper.get('[data-testid="mobile-tool-measure"]').classes()).toContain('mobile-shell__tool--active')

    for (const toolType of ['line', 'alignment-horizontal', 'alignment-vertical', 'rect', 'ellipse', 'angle', 'curve', 'freeform']) {
      expect(wrapper.find(`[data-testid="mobile-tool-measure-${toolType}"]`).exists()).toBe(true)
    }

    await wrapper.get('[data-testid="mobile-tool-measure-rect"]').trigger('click')

    expect(mockViewer.setActiveOperation.mock.calls.map(([operation]) => operation)).toContain('measure:rect')
    expect(wrapper.findAll('.mobile-shell__inline-tool--active')).toHaveLength(1)
    expect(wrapper.get('[data-testid="mobile-tool-measure-rect"]').classes()).toContain('mobile-shell__inline-tool--active')

    await wrapper.get('[data-testid="mobile-tool-pan"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.pan}`)
    expect(wrapper.get('[data-testid="mobile-tool-pan"]').classes()).toContain('mobile-shell__tool--active')
  })

  it('hides 2D alignment angle tools from the MPR measurement panel', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-measure"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-tool-measure-line"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-measure-alignment-horizontal"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-measure-alignment-vertical"]').exists()).toBe(false)
  })

  it('keeps Stack primary tools common and moves measure, annotate, export, and QA into the lower/more tiers', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:checked-mobile', revokeObjectUrl: vi.fn() })
    const ready = createStackTab()
    ready.imageSrc = urls.create(new Uint8Array([1]), 'image/png', {
      viewId: ready.viewId, frameId: '1', dataVersion: 'mobile', supportsSourceGeometryExport: true
    })
    mockViewer.__setActiveTab(ready)

    const wrapper = mountShell()
    const toolbarRows = wrapper.findAll('.mobile-shell__toolbar-row')
    const primaryToolbarIds = toolbarRows[0].findAll('button').map((button) => button.attributes('data-testid'))
    const secondaryToolbarIds = toolbarRows[1].findAll('button').map((button) => button.attributes('data-testid'))

    expect(primaryToolbarIds).toEqual([
      'mobile-tool-window',
      'mobile-tool-pan',
      'mobile-tool-zoom',
      'mobile-tool-scroll',
      'mobile-tool-measure'
    ])
    expect(secondaryToolbarIds).toEqual([
      'mobile-tool-play',
      'mobile-tool-annotate',
      'mobile-tool-color',
      'mobile-tool-transform',
      'mobile-more-button',
      'mobile-tool-reset'
    ])
    expect(wrapper.get('[data-testid="mobile-more-button"] .app-icon-stub').text()).toBe('dots-horizontal')
    expect(wrapper.find('[data-testid="mobile-tool-qa"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-export"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-tag"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-tool-play"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-inline-playback-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-playback-fps-slider"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')

    await wrapper.get('[data-testid="mobile-tool-annotate"]').trigger('click')
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}annotate:arrow`)

    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-measure"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-annotate"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-export"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-tag"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-sheet-tab-qa"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-qa-open-mtf"]').exists()).toBe(false)
    await wrapper.findAll('[data-testid="mobile-qa-tool"]')[1].trigger('click')
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}qa:water-phantom`)

    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-export"]').trigger('click')
    expect(wrapper.findAll('[data-testid="mobile-export-format"]')).toHaveLength(import.meta.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 5 : 4)
    expect(wrapper.find('[data-testid="mobile-sheet-title-icon"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="mobile-export-row-icon"]')).toHaveLength(0)

    await wrapper.get('[data-testid="mobile-sheet-tab-annotate"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-annotate-arrow"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-annotate-clear"]').exists()).toBe(true)
    urls.revokeAll()
  })

  it('checks only a displayed preset and never resets a new window domain to the previous preset', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    const initial = { ww: 256, wl: 128 }
    const display = (currentWindowInfo: typeof initial, initialWindowInfo = initial) =>
      mockViewer.__setActiveTab(createStackTab('series-1', { initialWindowInfo, currentWindowInfo }))
    display(initial)
    const wrapper = mountShell()
    const preset = () => wrapper.findAll('[data-testid="mobile-window-preset"]')[0]
    const more = () => wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await more()
    await preset().trigger('click')
    await more()
    expect.soft(preset().attributes('aria-checked')).toBe('false')
    display({ ww: 1500, wl: -600 })
    await nextTick()
    expect(preset().attributes('aria-checked')).toBe('true')
    for (const current of [{ ww: 700, wl: 1152 }, { ...initial }]) {
      display(current, current)
      await nextTick()
      expect.soft(preset().attributes('aria-checked')).toBe('false')
      await wrapper.get('[data-testid="mobile-window-reset"]').trigger('click')
      expect.soft(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({
        action: 'windowPreset', value: [current.ww, current.wl].join('|'), restoreSourceWindow: true
      })
    }
  })

  it.each(['PET', 'MPR'])('keeps a %s range tap through a same-volume repaint but never through a lost binding', async viewType => {
    const version = 'volume::' + 'a'.repeat(64)
    const petInfo = { seriesId: 'series-1', petUnit: 'source', supportsPetWindowCheck: true,
      petWindowMin: 1.25, petWindowMax: 42, autoWindowMin: 0, autoWindowMax: 20 } as ViewerTabItem['petInfo']
    const make = viewType === 'PET' ? createPetTab : createMprTab
    mockViewer.__setActiveTab(make('series-1', { petInfo, petFrameVersion: version }))
    const painted = ref(false)
    const retained = ref(version)
    panes.push(registerPresentedExportPane({
      matches: (id, key) => viewType === 'PET' ? id === 'pet-view' && key === 'single' : id === 'view-ax' && key === 'mpr-ax',
      readIdentity: () => painted.value ? { mode: 'remote', dataVersion: version, frameId: 'pet' } : null,
      readDisplayedVolume: () => retained.value,
      read: () => null, readNumericCorners: () => null
    }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-display"]').trigger('click')
    await wrapper.get('[data-testid="mobile-display-pet-range"]').trigger('click')
    const auto = wrapper.get<HTMLButtonElement>('[data-testid="pet-range-auto"]')
    expect(auto.element.disabled).toBe(true)
    // Startup dispatches the user's overlay preferences.
    mockViewer.triggerViewAction.mockClear()
    for (const changed of [true, false]) {
      painted.value = true
      await nextTick()
      await auto.trigger('pointerdown')
      painted.value = false
      await nextTick()
      expect(auto.element.disabled).toBe(false)
      await auto.trigger('click')
      expect(auto.element.disabled).toBe(true)
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      if (changed) {
        retained.value = 'volume::' + 'b'.repeat(64)
        await nextTick()
        retained.value = version
        await nextTick()
        expect(auto.element.disabled).toBe(true)
      }
      painted.value = true
      await nextTick()
      if (changed) expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    }
    expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'petWindow', value: 'petWindow:auto' })
  })

  it.each(['PET', 'MPR'])('uses explicit PET limits, never CT templates for independent %s views', async viewType => {
    const petInfo = { seriesId: 'series-1', supportsPetWindowCheck: true, petUnit: 'SUVbw', petUnitLabel: 'g/ml',
      petWindowMin: -3, petWindowMax: 17, autoWindowMin: -3, autoWindowMax: 17, unitOptions: [
        { unit: 'source', available: true, label: 'CNTS', scale: 1 },
        { unit: 'SUVbw', available: true, label: 'g/ml', scale: .001 }
      ] } as ViewerTabItem['petInfo']
    mockViewer.__setActiveTab(viewType === 'PET' ? createPetTab('series-1', { petInfo }) : createMprTab('series-1', { petInfo }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-display"]').trigger('click')
    await wrapper.get('[data-testid="mobile-display-pet-range"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-window-preset"]').exists()).toBe(false)
    await wrapper.get('[data-testid="pet-range-low"]').setValue('-5')
    await wrapper.get('[data-testid="pet-range-high"]').setValue('21')
    const apply = wrapper.get<HTMLButtonElement>('[data-testid="pet-range-apply"]')
    expect(apply.element.disabled).toBe(true)
    expect(wrapper.get<HTMLSelectElement>('[data-testid="pet-range-unit"]').element.disabled).toBe(true)
    const ready = ref(true)
    panes.push(registerPresentedExportPane({
      matches: (id, key) => viewType === 'PET' ? id === 'pet-view' && key === 'single' : id === 'view-ax' && key === 'mpr-ax',
      readIdentity: () => ready.value ? { mode: 'numeric', dataVersion: 'volume::' + 'd'.repeat(64), frameId: 'pet' } : null,
      read: () => null, readNumericCorners: () => null
    }))
    await nextTick()
    expect(apply.element.disabled).toBe(false)
    ready.value = false
    await nextTick()
    expect(apply.element.disabled).toBe(true)
    ready.value = true
    await nextTick()
    expect(apply.element.disabled).toBe(false)
    expect(wrapper.get<HTMLInputElement>('[data-testid="pet-range-low"]').element.value).toBe('-5')
    await apply.trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'petWindow', value: 'petWindow:-5:21' })
    await wrapper.get('[data-testid="pet-range-unit"]').setValue('source')
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'petUnit', value: 'petUnit:source' })
  })

  it('gives the topmost window dialog an accessible name and closes one level at a time', async () => {
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    const sheet = wrapper.get('.mobile-shell__sheet')
    expect(sheet.attributes('role')).toBe('dialog')
    expect(wrapper.get('.mobile-shell__viewer').attributes()).toHaveProperty('inert')
    expect(wrapper.get('[data-testid="mobile-sheet-tab-window"]').attributes('aria-pressed')).toBe('true')
    await wrapper.get('[data-testid="mobile-window-add-custom"]').trigger('click')
    const modal = wrapper.get('[data-testid="mobile-window-custom-dialog"]')
    expect(modal.element.tagName).toBe('DIALOG')
    expect(modal.attributes('aria-label')).toBe('添加窗模板')
    await modal.trigger('cancel')
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(false)
    await sheet.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
    expect(wrapper.get('.mobile-shell__viewer').attributes()).not.toHaveProperty('inert')
  })

  it.each(['replace', 'round trip'])('cancels the window editor when its target changes (%s)', async reason => {
    const initial = createStackTab()
    mockViewer.__setActiveTab(initial)
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-window-add-custom"]').trigger('click')
    const confirm = wrapper.get('[data-testid="mobile-window-custom-confirm"]')
    mockViewer.triggerViewAction.mockClear()
    mockViewer.__setActiveTab(createStackTab('series-2', { viewId: 'new-view' }))
    if (reason === 'round trip') mockViewer.__setActiveTab(initial)
    await confirm.trigger('click')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(false)
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
  })

  it('rejects an empty or non-positive window without applying a fallback and accepts fractional widths', async () => {
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-window-add-custom"]').trigger('click')
    const ww = wrapper.get<HTMLInputElement>('[data-testid="mobile-window-custom-ww"]')
    const wl = wrapper.get<HTMLInputElement>('[data-testid="mobile-window-custom-wl"]')
    const submit = wrapper.get<HTMLButtonElement>('[data-testid="mobile-window-custom-confirm"]')
    mockViewer.triggerViewAction.mockClear()
    for (const [width, level] of [['0', '1'], ['-10', '2'], ['', '2'], ['1', '']]) {
      await ww.setValue(width)
      await wl.setValue(level)
      expect(submit.element.disabled).toBe(true)
      await submit.trigger('click')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    }
    await ww.setValue('0.125')
    await wl.setValue('-2.5')
    expect(ww.element.checkValidity()).toBe(true)
    expect(wl.element.checkValidity()).toBe(true)
    expect(submit.element.disabled).toBe(false)
  })

  it('keeps mobile reset and clear actions in fixed sheet footers', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', {
      initialWindowInfo: { ww: 350, wl: 45 }
    }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-sheet-footer-actions"]').exists()).toBe(true)
    const windowPanel = wrapper.get('.mobile-shell__window-panel')
    const windowScroll = wrapper.get('.mobile-shell__window-panel .mobile-shell__sheet-scroll')
    const windowFooter = wrapper.get('[data-testid="mobile-sheet-footer-actions"]')
    expect(windowPanel.element.lastElementChild).toBe(windowFooter.element)
    expect(windowFooter.element.previousElementSibling).toBe(windowScroll.element)
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-window-custom-zh"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-window-add-custom"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-window-add-custom"]').classes()).toContain('mobile-shell__footer-action--primary')
    await wrapper.get('[data-testid="mobile-window-add-custom"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-window-custom-zh"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-window-custom-cancel"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-window-add-custom"]').trigger('click')
    await wrapper.get('[data-testid="mobile-window-custom-zh"]').setValue('测试窗')
    await wrapper.get('[data-testid="mobile-window-custom-en"]').setValue('Test Window')
    await wrapper.get('[data-testid="mobile-window-custom-ww"]').setValue('420')
    await wrapper.get('[data-testid="mobile-window-custom-wl"]').setValue('24')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-window-custom-confirm"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'windowPreset', value: '400|40' })
    expect(wrapper.find('[data-testid="mobile-window-custom-dialog"]').exists()).toBe(false)

    expect(wrapper.get('[data-testid="mobile-window-reset"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-window-reset"]').classes()).not.toContain('mobile-shell__footer-action--danger')
    expect(wrapper.get('[data-testid="mobile-window-reset"] .app-icon-stub').text()).toBe('reset')
    expect(wrapper.find('[data-testid="mobile-window-reset"] small').exists()).toBe(false)
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-window-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'windowPreset', value: '350|45', restoreSourceWindow: true })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)

    await wrapper.findAll('[data-testid="mobile-window-preset"]')[0].trigger('click')
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-window-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'windowPreset', value: '1500|-600' })

    await wrapper.get('[data-testid="mobile-sheet-tab-transform"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-transform-reset"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-transform-reset"]').classes()).not.toContain('mobile-shell__footer-action--danger')
    expect(wrapper.get('[data-testid="mobile-transform-reset"] .app-icon-stub').text()).toBe('reset')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-transform-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'transformReset' })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-sheet-tab-measure"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-measure-line"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-measure-alignment-horizontal"] small').text()).toBe(
      '沿床板或模体边缘拖动，测量相对 DICOM 物理水平的偏角'
    )
    expect(wrapper.get('[data-testid="mobile-measure-alignment-vertical"] small').text()).toBe(
      '沿床板或模体边缘拖动，测量相对 DICOM 物理垂直的偏角'
    )
    expect(wrapper.get('[data-testid="mobile-measure-clear"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-measure-clear"] .app-icon-stub').text()).toBe('reset')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-measure-clear"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'clearMeasurements' })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-sheet-tab-annotate"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-annotate-arrow"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-annotate-clear"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-annotate-clear"]').classes()).not.toContain('mobile-shell__action-row')
    expect(wrapper.get('[data-testid="mobile-annotate-clear"] .app-icon-stub').text()).toBe('reset')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-annotate-clear"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'clearAnnotations' })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)
  })

  it('uses the same menu sheet presentation for More across mobile view types', async () => {
    const cases: Array<{
      name: string
      tab: ViewerTabItem
      series: ReturnType<typeof createSeries>[]
      colorTab?: boolean
    }> = [
      { name: 'stack', tab: createStackTab(), series: [createSeries()], colorTab: true },
      { name: 'pet', tab: createPetTab(), series: [createSeries({ modality: 'PT', seriesId: 'pet-series' })], colorTab: true },
      {
        name: 'compare',
        tab: createCompareTab(),
        series: [
          createSeries({ seriesId: 'series-1' }),
          createSeries({ seriesId: 'series-2', seriesDescription: 'Target CT' })
        ],
        colorTab: true
      },
      { name: 'mpr', tab: createMprTab(), series: [createSeries()], colorTab: true },
      { name: 'four-d', tab: createFourDTab(), series: [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })], colorTab: true },
      { name: 'volume', tab: createVolumeTab(), series: [createSeries()], colorTab: true },
      {
        name: 'fusion',
        tab: createFusionTab(),
        colorTab: true,
        series: [
          createSeries({ seriesId: 'ct-series', modality: 'CT' }),
          createSeries({ seriesId: 'pet-series', modality: 'PT' })
        ]
      }
    ]

    for (const item of cases) {
      mockViewer.seriesList.value = item.series
      mockViewer.selectedSeriesId.value = item.series[0]?.seriesId ?? 'series-1'
      mockViewer.__setActiveTab(item.tab)
      const wrapper = mountShell()

      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      expect(wrapper.get('.mobile-shell__sheet').classes(), item.name).toContain('mobile-shell__sheet--presentation-menu')
      expect(wrapper.get('.mobile-shell__sheet').classes(), item.name).not.toContain('mobile-shell__sheet--presentation-focused')

      for (const tabKey of ['favorites', 'window']) {
        if (!wrapper.find(`[data-testid="mobile-sheet-tab-${tabKey}"]`).exists()) {
          continue
        }
        await wrapper.get(`[data-testid="mobile-sheet-tab-${tabKey}"]`).trigger('click')
        expect(wrapper.get('.mobile-shell__sheet').classes(), `${item.name} ${tabKey}`).toContain('mobile-shell__sheet--presentation-menu')
        expect(wrapper.find('.mobile-shell__sheet-handle').exists(), `${item.name} ${tabKey}`).toBe(true)
        expect(wrapper.find('.mobile-shell__sheet-header').exists(), `${item.name} ${tabKey}`).toBe(true)
        expect(wrapper.find('.mobile-shell__sheet-tabs').exists(), `${item.name} ${tabKey}`).toBe(true)
      }

      if (item.colorTab && wrapper.find('[data-testid="mobile-sheet-tab-color"]').exists()) {
        await wrapper.get('[data-testid="mobile-sheet-tab-color"]').trigger('click')
        expect(wrapper.get('.mobile-shell__sheet').classes(), `${item.name} color`).toContain('mobile-shell__sheet--presentation-menu')
        expect(wrapper.get('.mobile-shell__sheet').classes(), `${item.name} color`).toContain('mobile-shell__sheet--color')
        expect(wrapper.get('.mobile-shell__sheet').classes(), `${item.name} color`).not.toContain('mobile-shell__sheet--presentation-focused')
      }

      wrapper.unmount()
    }
  })

  it('toggles mobile display overlays through viewer actions', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { showCornerInfo: true, showPseudocolorBar: true, showScaleBar: true }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-display"]').trigger('click')
    await wrapper.get('[data-testid="mobile-display-cornerInfo"]').trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'displayOverlay',
      overlay: 'cornerInfo',
      enabled: false
    })

    await wrapper.get('[data-testid="mobile-display-pseudocolorBar"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'displayOverlay',
      overlay: 'pseudocolorBar',
      enabled: false
    })
  })

  it('exposes the 3D orientation-cube setting in the mobile display sheet', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createVolumeTab('series-1', { showVolumeOrientationCube: true }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-display"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-display-volumeOrientationCube"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-display-scaleBar"]').exists()).toBe(false)
    await wrapper.get('[data-testid="mobile-display-volumeOrientationCube"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'displayOverlay',
      overlay: 'volumeOrientationCube',
      enabled: false
    })

    wrapper.unmount()
  })

  it('offers 2D, MPR, 3D, and 4D open actions from the mobile series sheet', async () => {
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    mockViewer.openSeriesView.mockImplementation(async (seriesId, type) => {
      if (type === 'MPR') mockViewer.__setActiveTab(createMprTab(seriesId))
      if (type === '3D') mockViewer.__setActiveTab(createVolumeTab(seriesId))
      if (type === '4D') mockViewer.__setActiveTab(createFourDTab(seriesId))
    })
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-open-stack"]').text()).toBe('2D')
    await wrapper.get('[data-testid="mobile-open-stack"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })

    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-mpr"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'MPR', { useHangingProtocol: false })
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('mpr-ax')

    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-3d"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', '3D', { useHangingProtocol: false })
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('volume')

    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-4d"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', '4D', { useHangingProtocol: false })
  })

  it('explains a source conflict only on the affected row and keeps independent reading available', async () => {
    const a = createSeries({ viewCapabilities: {
      '4d': { supported: false, blockedCode: 'phase-source-conflict', blockedReason: 'private-folder-id' }
    } })
    const b = createSeries({ seriesId: 'other', seriesDescription: 'Other' })
    mockViewer.seriesList.value = [a, b]
    mockViewer.selectedSeriesId.value = a.seriesId
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const warning = () => wrapper.find('[data-testid="mobile-4d-conflict"]')
    expect(warning().text()).toContain('同一影像标识')
    expect(warning().text()).not.toContain('private-folder-id')
    expect(wrapper.find('[data-testid="mobile-open-4d"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-open-stack"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-open-mpr"]').exists()).toBe(true)
    await wrapper.findAll('[data-testid="mobile-series-selector"]')[1].trigger('click')
    expect(warning().exists()).toBe(false)
  })

  it('hides unsupported view actions from the mobile series sheet', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-open-stack"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-open-mpr"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-open-3d"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-open-4d"]').exists()).toBe(false)
  })

  it('opens the selected non-image document from a series sheet containing source images', async () => {
    mockViewer.seriesList.value = [createSeries(), createSeries({
      seriesId: 'seg', seriesDescription: 'Segments', modality: 'SEG', isImageSeries: false, preferredViewType: 'Tag'
    })]
    mockViewer.__setActiveTab(createStackTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const row = () => wrapper.findAll('.mobile-shell__series-row').find(item => item.text().includes('Segments'))
    expect(row()).toBeDefined()
    await row()!.get('[data-testid="mobile-series-selector"]').trigger('click')
    const tag = row()!.find('[data-testid="mobile-series-open-tag"]')
    expect(tag.exists()).toBe(true)
    await tag.trigger('click')
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('seg', 'Tag', { useHangingProtocol: false })
  })

  it.each([['zh-CN', '对比'], ['en-US', 'Compare']])('opens Compare from the mobile series sheet using the current series as source (%s)', async (locale, label) => {
    mockLocale.value = locale
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'series-1', seriesDescription: 'Source CT' }),
      createSeries({ seriesId: 'series-2', seriesDescription: 'Target CT' })
    ]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1'))

    mockViewer.openSeriesCompare.mockImplementationOnce(async () => {
      mockViewer.__setActiveTab(createCompareTab())
    })
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    const rows = wrapper.findAll('.mobile-shell__series-row')
    expect(rows[0].get('[data-testid="mobile-series-selector"]').attributes('aria-expanded')).toBe('true')
    const compareButtons = wrapper.findAll('[data-testid="mobile-open-compare"]')

    expect(compareButtons).toHaveLength(1)
    expect(compareButtons[0].text()).toBe(label)
    expect(compareButtons[0].attributes('disabled')).toBeUndefined()

    await compareButtons[0].trigger('click')
    await wrapper.get('[data-testid="mobile-compare-target"]').trigger('click')

    expect(mockViewer.openSeriesCompare).toHaveBeenCalledWith('series-1', 'series-2')
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('compare-a')
  })

  it('keeps the comparison picker open when the source has another cached mobile tab', async () => {
    const current = createSeries({ seriesId: 'current', seriesDescription: 'Current' })
    const source = createSeries({ seriesId: 'source', seriesDescription: 'Repeat' })
    const target = { ...source, seriesId: 'target' }
    mockViewer.seriesList.value = [current, source, target]
    mockViewer.selectedSeriesId.value = current.seriesId
    mockViewer.__setActiveTab(createStackTab(current.seriesId, { key: 'current-tab' }))
    mockViewer.selectSeries.mockImplementationOnce(id => {
      mockViewer.__setActiveTab(createStackTab(id, { key: 'cached-tab' }))
    })
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
    await wrapper.findAll('[data-testid="mobile-series-selector"]')[1].trigger('click')
    await wrapper.get('[data-testid="mobile-open-compare"]').trigger('click')
    await flushPromises()
    const options = wrapper.findAll('[data-testid="mobile-compare-target"]')
    expect(options.map(row => row.get('strong').text())).toEqual(['Current', '[3] Repeat'])
    expect(mockViewer.activeTab.value?.seriesId).toBe(current.seriesId)
    expect(mockViewer.selectSeries).not.toHaveBeenCalled()
    await options[1].trigger('click')
    expect(mockViewer.openSeriesCompare).toHaveBeenCalledWith(source.seriesId, target.seriesId)
  })

  it('uses the active Compare pane for slice slider deltas', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'series-1', seriesDescription: 'Source CT' }),
      createSeries({ seriesId: 'series-2', seriesDescription: 'Target CT' })
    ]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createCompareTab())

    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-compare-stub"]').exists()).toBe(true)

    await wrapper.get('[data-testid="stub-compare-b"]').trigger('click')

    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('compare-b')

    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '6'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'compare-b', deltaY: 3, exact: true })
  })

  it('toggles Compare sync settings from the unified More sheet', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'series-1', seriesDescription: 'Source CT' }),
      createSeries({ seriesId: 'series-2', seriesDescription: 'Target CT' })
    ]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createCompareTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    expect(wrapper.get('.mobile-shell__sheet').classes()).toContain('mobile-shell__sheet--presentation-menu')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-compare"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-compare"]').classes()).toContain('mobile-shell__sheet-tab--active')
    const controls = wrapper.findAll('[data-testid="mobile-compare-sync"]')
    expect(controls[1].attributes('role')).toBe('switch')
    expect(controls[1].attributes('aria-checked')).toBe('true')
    expect(controls[1].text()).toContain('标定一致')
    await controls[0].trigger('click')

    expect(mockViewer.handleCompareSyncChange).toHaveBeenCalledWith({
      tabKey: 'compare-tab',
      key: 'scroll',
      value: false
    })
  })

  it('highlights the active 2D, MPR, 3D, or 4D view action in the series sheet', async () => {
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-open-stack"]').attributes('data-active')).toBe('true')
    expect(wrapper.get('[data-testid="mobile-open-mpr"]').attributes('data-active')).toBe('false')

    mockViewer.__setActiveTab(createMprTab())
    await flushPromises()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-open-stack"]').attributes('data-active')).toBe('false')
    expect(wrapper.get('[data-testid="mobile-open-mpr"]').attributes('data-active')).toBe('true')

    mockViewer.__setActiveTab(createVolumeTab())
    await flushPromises()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-open-3d"]').attributes('data-active')).toBe('true')

    mockViewer.__setActiveTab(createFourDTab())
    await flushPromises()
    await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-open-4d"]').attributes('data-active')).toBe('true')
  })

  it.each(['surface', 'volume'] as const)('starts fresh %s controls when the active 3D view changes', async (mode) => {
    const panel = `[data-testid="mobile-${mode}-config-panel"]`
    mockViewer.seriesList.value = [createSeries(), createSeries({ seriesId: 'series-2' })]
    mockViewer.__setActiveTab(createVolumeTab('series-1', { viewId: 'vol1', render3dMode: mode }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-volumeParams"]').trigger('click')
    const previous = wrapper.get(panel).element
    mockViewer.__setActiveTab(createVolumeTab('series-1', { viewId: 'vol1', render3dMode: mode }))
    await flushPromises()
    expect(wrapper.get(panel).element).toBe(previous)
    mockViewer.__setActiveTab(createVolumeTab('series-2', { viewId: 'vol2', render3dMode: mode }))
    await flushPromises()
    expect(wrapper.get(panel).element).not.toBe(previous)
  })

  it.each(['MR', 'MRI'])('uses only MR presets and waits for %s parameters instead of loading CT defaults', async (modality) => {
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createVolumeTab('series-1', { volumePreset: undefined }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-volumeParams"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-volume-config-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-volume-params"] [role="status"]').text()).toContain('参数')
    const volumeRenderConfig = createDefaultVolumeRenderConfig('mrMip')
    mockViewer.__setActiveTab(createVolumeTab('series-1', { volumePreset: 'volumePreset:mrMip', volumeRenderConfig }))
    await flushPromises()
    expect(wrapper.find('[data-testid="mobile-volume-config-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-tool-color"] .app-icon-stub').text()).toBe('mip')
    await wrapper.get('[data-testid="mobile-tool-color"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-volume-projection"]').text()).toContain('MIP')
    expect(wrapper.find('[data-testid="mobile-volume-render-mode"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="mobile-volume-preset"] strong').map(el => el.text()))
      .toEqual(['MR-Default', 'MR-MIP', 'MR-Angio'])
  })

  it.each([
    ['CT', undefined], ['CT', false], ['CBCT', false], ['CBCT', true], ['MR', true],
    ['MRI', true], ['PT', true], ['NM', true], ['', true]
  ] as const)('does not offer table removal on %s with capability %s', async (modality, supportsRemoveBed) => {
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      seriesModality: modality,
      volumeRenderOptions: { removeBed: false, supportsRemoveBed, clip: null }
    }))
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-volumeRemoveBed"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-volumeClip"]').exists()).toBe(true)
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'volumeRenderOptions' }))
  })

  it.each([
    { viewId: '' }, { seriesModality: 'PT' }, { seriesModality: 'MR' }, { petInfo: { seriesId: 'series-1', sourceUnit: 'BQML' } }
  ])('ignores table removal capability without an unambiguous CT target %j', async (override) => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      volumeRenderOptions: { removeBed: false, supportsRemoveBed: true, clip: null },
      ...override
    }))
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-volumeRemoveBed"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('removes the CT-only action as soon as a new 3D view has no capability', async () => {
    mockViewer.seriesList.value = [createSeries(), createSeries({ seriesId: 'series-2' })]
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      volumeRenderOptions: { removeBed: false, supportsRemoveBed: true, clip: null }
    }))
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-volumeRemoveBed"]').exists()).toBe(true)
    mockViewer.__setActiveTab(createVolumeTab('series-2', { viewId: 'another-view' }))
    await flushPromises()
    expect(wrapper.find('[data-testid="mobile-tool-volumeRemoveBed"]').exists()).toBe(false)
  })

  it.each(['disconnected', 'reconnecting'] as const)('freezes 3D commands while %s and requires a fresh tap', async state => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      volumeRenderOptions: { removeBed: false, supportsRemoveBed: true, clip: null }
    }))
    const wrapper = mountShell()
    const tool = (name: string) => wrapper.get(`[data-testid="mobile-tool-${name}"]`)
    expect(tool('reset').attributes('disabled')).toBeUndefined()
    await tool('volumeOrientation').trigger('click')
    mockViewer.triggerViewAction.mockClear()
    mockViewer.connectionState.value = state
    await nextTick()
    expect(wrapper.get('[role="status"]').text()).toContain('3D')
    for (const name of ['volume-orientation-L', 'volume-orientation-reset', 'volumeOrientation']) {
      expect(tool(name).attributes('disabled')).toBeDefined()
      await tool(name).trigger('click')
    }
    // A click forwarded by the orientation cube cannot bypass the button state.
    await wrapper.get('[data-testid="stub-volume-orientation"]').trigger('click')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    mockViewer.connectionState.value = 'connected'
    await nextTick()
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    await tool('volume-orientation-L').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledExactlyOnceWith({
      action: 'volumeOrientation', value: 'L', viewportKey: 'volume'
    })
    mockViewer.triggerViewAction.mockClear()
    mockViewer.connectionState.value = state
    await nextTick()
    for (const name of ['reset', 'volumeClip', 'volumeParams', 'volumeRemoveBed', 'color']) {
      expect(tool(name).attributes('disabled')).toBeDefined()
      await tool(name).trigger('click')
    }
    mockViewer.connectionState.value = 'connected'
    await nextTick()
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    await tool('reset').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledExactlyOnceWith({ action: 'reset' })
    wrapper.unmount()
  })

  it('renders the mobile 3D viewport and exposes volume render controls', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      volumeRenderOptions: { removeBed: false, supportsRemoveBed: true, clip: null }
    }))

    const wrapper = mountShell()

    expect(wrapper.find('[data-testid="mobile-volume-stub"]').exists()).toBe(true)
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
    expect(wrapper.find('[data-testid="mobile-tool-zoom"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-measure"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-transform"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-color"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-volumeParams"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-layout"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tool-export"]').exists()).toBe(false)
    const toolbarRows = wrapper.findAll('.mobile-shell__toolbar-row')
    expect(toolbarRows[0].findAll('.mobile-shell__tool')).toHaveLength(5)
    expect(toolbarRows[1].findAll('.mobile-shell__tool')).toHaveLength(5)
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').text()).toContain('去床板')
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"] .app-icon-stub').text()).toBe('bed-visible')

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'volumeRenderOptions',
      enabled: true
    })

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volumeOrientation"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-tool-volumeOrientation"]').classes()).toContain('mobile-shell__tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-volumeOrientation"] .app-icon-stub').text()).toBe('orientation-face-oblique')
    expect(wrapper.get('[data-testid="mobile-tool-volumeOrientation"]').text()).toContain('朝向')
    expect(wrapper.get('[data-testid="mobile-tool-volume-orientation-S"]').text()).toContain('Superior')
    expect(wrapper.get('[data-testid="mobile-tool-volume-orientation-S"]').text()).toContain('头侧')

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volume-orientation-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'volumeOrientation',
      value: 'A',
      viewportKey: 'volume'
    })

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volumeOrientation"]').trigger('click')
    await wrapper.get('[data-testid="mobile-tool-volume-orientation-S"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'volumeOrientation',
      value: 'S',
      viewportKey: 'volume'
    })

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="stub-volume-orientation"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'volumeOrientation',
      value: 'P',
      viewportKey: 'volume'
    })

    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-export"]').trigger('click')
    expect(wrapper.findAll('[data-testid="mobile-export-format"]')).toHaveLength(2)
    await wrapper.get('.mobile-shell__sheet-close').trigger('click')

    expect(wrapper.get('[data-testid="mobile-tool-color"] .app-icon-stub').text()).toBe('render-volume')
    await wrapper.get('[data-testid="mobile-tool-color"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-tool-rotate3d"]').classes()).toContain('mobile-shell__tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-color"]').classes()).not.toContain('mobile-shell__tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-color"]').classes()).toContain('mobile-shell__tool--panel-open')
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    const modeButtons = wrapper.findAll('[data-testid="mobile-volume-render-mode"]')
    expect(modeButtons[0].classes()).toContain('mobile-shell__action-row--active')
    const presetButtons = wrapper.findAll('[data-testid="mobile-volume-preset"]')
    expect(presetButtons.some((button) => button.classes().includes('mobile-shell__action-row--active'))).toBe(true)
    await modeButtons[0].trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'render3dMode', value: 'render3dMode:volume' })

    await wrapper.get('[data-testid="mobile-tool-volumeParams"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-volume-config-panel"]').exists()).toBe(true)

    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      volumeRenderOptions: {
        removeBed: true,
        supportsRemoveBed: true,
        clip: null
      }
    }))
    await flushPromises()
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').text()).toContain('去床已开')
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"] .app-icon-stub').text()).toBe('bed-hidden')
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').classes()).not.toContain('mobile-shell__tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').classes()).toContain('mobile-shell__tool--state-on')
    expect(wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').attributes('aria-pressed')).toBe('true')

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volumeRemoveBed"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'volumeRenderOptions',
      enabled: false
    })

    mockViewer.activeOperation.value = `${STACK_OPERATION_PREFIX}volumeClip:outside`
    mockViewer.setActiveOperation.mockClear()
    await wrapper.get('[data-testid="mobile-tool-volumeClip"]').trigger('click')

    expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}volumeClip:inside`)
    expect(wrapper.find('[data-testid="mobile-volume-clip-footer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-volume-clip-reset"]').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-tool-volume-clip-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'volumeClipReset' })
    expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
  })

  it('shows mobile surface presets and opens surface 3D params for surface rendering', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createVolumeTab('series-1', {
      render3dMode: 'surface',
      surfaceRenderConfig: {
        preset: 'softTissue'
      } as ViewerTabItem['surfaceRenderConfig']
    }))

    const wrapper = mountShell()

    expect(wrapper.get('[data-testid="mobile-tool-color"] .app-icon-stub').text()).toBe('render-surface')
    await wrapper.get('[data-testid="mobile-tool-color"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    const modeButtons = wrapper.findAll('[data-testid="mobile-volume-render-mode"]')
    expect(modeButtons[1].classes()).toContain('mobile-shell__action-row--active')
    const presetButtons = wrapper.findAll('[data-testid="mobile-volume-preset"]')
    const softTissuePreset = presetButtons.find((button) => button.text().includes('Soft Tissue'))
    expect(softTissuePreset?.classes()).toContain('mobile-shell__action-row--active')

    mockViewer.triggerViewAction.mockClear()
    const highDensityPreset = presetButtons.find((button) => button.text().includes('High Density'))
    expect(highDensityPreset).toBeTruthy()
    await highDensityPreset!.trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({
      action: 'surfacePreset',
      value: 'surfacePreset:highDensity'
    })

    await wrapper.get('[data-testid="mobile-tool-volumeParams"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-surface-config-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-volume-config-panel"]').exists()).toBe(false)
  })

  it.each([
    ['fusion-overlay-ax', 'HotIron'],
    ['fusion-pet-ax', 'BWInverse'],
    ['fusion-pet-cor-mip', 'PET']
  ])('offers a separate color target for %s without changing the active pane or registration', async (target, current) => {
    const tab = createFusionTab({
      fusionManualRegistration: true,
      fusionPseudocolorPresets: {
        'fusion-ct-ax': 'bw',
        'fusion-overlay-ax': 'hotiron',
        'fusion-pet-ax': 'bwinverse',
        'fusion-pet-cor-mip': 'pet'
      },
      fusionInfo: {
        paneRole: 'fusion-ct-ax', ctSeriesId: 'ct-series', petSeriesId: 'pet-series',
        petPseudocolorPreset: 'hotiron', petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 12,
        alpha: 0.62, revision: 3,
        registration: { translateRowMm: 4, translateColMm: -7, rotationDegrees: 14, saved: true }
      }
    })
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    const get = (id: string) => wrapper.get(`[data-testid="${id}"]`)
    expect(wrapper.find('[data-testid="mobile-tool-color"]').exists()).toBe(false)
    mockViewer.setActiveViewportKey.mockClear()
    mockViewer.triggerViewAction.mockClear()
    const before = JSON.stringify(tab.fusionInfo)
    await get('mobile-more-button').trigger('click')
    await get('mobile-sheet-tab-color').trigger('click')
    expect(get('mobile-fusion-color-fusion-overlay-ax').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="mobile-fusion-color-fusion-ct-ax"]').exists()).toBe(false)
    await get(`mobile-fusion-color-${target}`).trigger('click')
    expect(get(`mobile-fusion-color-${target}`).attributes('aria-pressed')).toBe('true')
    const options = wrapper.findAll('[data-testid="mobile-fusion-pseudocolor"]')
    expect(options.map(row => row.get('strong').text())).toEqual(['BlackBody', 'BW', 'BWInverse', 'HotIron', 'HotMetal', 'PET', 'Rainbow'])
    expect(options.filter(row => row.attributes('aria-checked') === 'true').map(row => row.get('strong').text())).toEqual([current])
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    await options[0].trigger('click')
    expect(mockViewer.triggerViewAction.mock.calls).toEqual([[{
      action: 'fusionPanePseudocolor', value: `fusionPanePseudocolor:${target}:blackbody`
    }]])
    expect(mockViewer.setActiveViewportKey).not.toHaveBeenCalled()
    expect(JSON.stringify(tab.fusionInfo)).toBe(before)
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
  })

  it('starts each color sheet on the displayed PET pane and cannot send a missing target to another pane', async () => {
    const tab = createFusionTab()
    tab.fusionViewIds!['fusion-pet-cor-mip'] = ''
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    const get = (id: string) => wrapper.get(`[data-testid="${id}"]`)
    await get('stub-fusion-pet').trigger('click')
    await get('mobile-more-button').trigger('click')
    await get('mobile-sheet-tab-color').trigger('click')
    expect(get('mobile-fusion-color-fusion-pet-ax').attributes('aria-pressed')).toBe('true')
    expect(get('mobile-fusion-color-fusion-pet-cor-mip').attributes('disabled')).toBeDefined()
    await get('mobile-fusion-color-fusion-overlay-ax').trigger('click')
    await get('mobile-sheet-tab-display').trigger('click')
    await get('mobile-sheet-tab-color').trigger('click')
    expect(get('mobile-fusion-color-fusion-pet-ax').attributes('aria-pressed')).toBe('true')
    mockViewer.triggerViewAction.mockClear()
    mockViewer.__setActiveTab({ ...tab, fusionViewIds: { ...tab.fusionViewIds!, 'fusion-pet-ax': '' } })
    await nextTick()
    expect(get('mobile-fusion-pseudocolor').attributes('disabled')).toBeDefined()
    await get('mobile-fusion-pseudocolor').trigger('click')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
  })

  function openFusionDisplayFixture() {
    const tab = createFusionTab({
      fusionManualRegistration: true,
      fusionInfo: {
        paneRole: 'fusion-overlay-ax', ctSeriesId: 'ct-series', petSeriesId: 'pet-series',
        petPseudocolorPreset: 'hotiron', petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 21.5,
        alpha: 0.62, revision: 3,
        registration: { translateRowMm: 4, translateColMm: -7, rotationDegrees: 14, saved: true }
      },
      petInfo: {
        seriesId: 'pet-series', petUnit: 'SUVbw', controlWindowMax: 28.25, autoWindowMax: 28,
        unitOptions: [
          { unit: 'SUVbw', label: 'g/ml (SUVbw)', available: true, autoWindowMax: 28 },
          { unit: 'kBqml', label: 'kBq/ml', available: true, autoWindowMax: 20 },
          { unit: 'SUL', label: 'SUL', available: false, reason: 'Missing weight' }
        ]
      }
    })
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    const get = (id: string) => wrapper.get(`[data-testid="mobile-${id}"]`)
    const open = async () => {
      await get('more-button').trigger('click')
      await get('sheet-tab-fusionPet').trigger('click')
      mockViewer.triggerViewAction.mockClear()
    }
    return { tab, get, wrapper, open }
  }

  it('applies mobile fusion limits only in the confirmed source and unit', async () => {
    const { tab, get, wrapper, open } = openFusionDisplayFixture()
    await open()
    expect(get('pet-unit-SUVbw').attributes('aria-pressed')).toBe('true')
    expect(get('pet-unit-SUL').attributes('disabled')).toBeDefined()
    await get('pet-unit-SUL').trigger('click')
    for (const bad of ['', '0', '-3', '28.26', '42']) {
      await get('pet-upper').setValue(bad)
      expect(get('pet-upper-apply').attributes('disabled')).toBeDefined()
    }
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    await get('pet-upper').setValue('12.25')
    await get('pet-upper-apply').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionPetWindow', value: 'fusionPetWindow:0:12.25' })
    await get('pet-upper').setValue('10')
    await get('pet-unit-kBqml').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'fusionPetUnit', value: 'fusionPetUnit:kBqml' })
    mockViewer.__setActiveTab({ ...tab, pendingFusionPetUnit: { unit: 'kBqml', views: ['fusion-pet'] } })
    await nextTick()
    expect(get('fusion-display').attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[data-testid="mobile-pet-upper"]').exists()).toBe(false)
    mockViewer.__setActiveTab({ ...tab,
      fusionInfo: { ...tab.fusionInfo!, petUnit: 'kBqml', petWindowMax: 20 },
      petInfo: { ...tab.petInfo!, petUnit: 'kBqml', controlWindowMax: 20 }
    })
    await nextTick()
    expect((get('pet-upper').element as HTMLInputElement).value).toBe('20')
    expect(get('pet-unit-kBqml').attributes('aria-pressed')).toBe('true')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(2)
    await get('fusion-pet-display-reset').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'fusionPetDisplayReset' })
  })

  it('does not submit a rounded default PET limit and explains reset before it can be tapped', async () => {
    const { tab, get, open } = openFusionDisplayFixture()
    const high = 27.999998092651367
    mockViewer.__setActiveTab({ ...tab, fusionInfo: { ...tab.fusionInfo!, petWindowMax: high } })
    await nextTick()
    await open()
    expect((get('pet-upper').element as HTMLInputElement).value).toBe('28')
    expect(get('pet-upper-apply').attributes('disabled')).toBeDefined()
    await get('pet-upper').trigger('submit')
    await get('pet-upper-apply').trigger('click')
    expect(get('fusion-pet-display-reset').attributes('aria-describedby')).toBe('mobile-pet-reset-note')
    expect(get('fusion-display').get('#mobile-pet-reset-note').text()).toContain('HotIron')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    mockViewer.__setActiveTab({
      ...tab,
      fusionInfo: { ...tab.fusionInfo!, petWindowMax: 0.00001234567 },
      petInfo: { ...tab.petInfo!, controlWindowMax: 0.00001234567 }
    })
    await nextTick()
    expect(Number((get('pet-upper').element as HTMLInputElement).value)).toBe(0.00001234567)
    expect(get('pet-upper-apply').attributes('disabled')).toBeDefined()
  })

  it('does not submit a zero-based fusion interval below the manual PET width', async () => {
    const { get, open } = openFusionDisplayFixture()
    await open()
    const field = get('pet-upper')
    const apply = get('pet-upper-apply')
    for (const bad of ['0.0000009', '0.000000001']) {
      await field.setValue(bad)
      expect(field.attributes('aria-invalid')).toBe('true')
      expect(apply.attributes('disabled')).toBeDefined()
      await field.trigger('submit')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    }
    expect(Number(field.attributes('min'))).toBe(0.000001)
    expect(get('fusion-display').text()).toContain('0.000001')
    for (const valid of ['0.000001', '0.0000015', '0.0002845']) {
      await field.setValue(valid)
      expect(apply.attributes('disabled')).toBeUndefined()
      await apply.trigger('click')
      expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({
        action: 'fusionPetWindow', value: 'fusionPetWindow:0:' + valid
      })
    }
  })

  it('shows the signed PET range without offering a zero-based overwrite', async () => {
    const { tab, get, wrapper, open } = openFusionDisplayFixture()
    mockViewer.__setActiveTab({ ...tab, fusionInfo: { ...tab.fusionInfo!, petWindowMin: -3, petWindowMax: 17 } })
    await nextTick()
    await open()
    expect(wrapper.find('[data-testid="mobile-pet-upper"]').exists()).toBe(false)
    expect(get('fusion-display').text()).toContain('−3')
    expect(get('fusion-display').text()).toContain('17')
    expect(get('fusion-display').text()).toContain('SUVbw')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
  })

  it('drops a pending PET range on re-registration and checks the reset unit before dispatch', async () => {
    const { tab, get, open } = openFusionDisplayFixture()
    const source = createSeries({ seriesId: 'pet-series', modality: 'PT', dataVersion: 'before' })
    mockViewer.seriesList.value = [source]
    await open()
    await get('pet-upper').setValue('13.4')
    mockViewer.seriesList.value = [{ ...source, dataVersion: 'after' }]
    await nextTick()
    expect((get('pet-upper').element as HTMLInputElement).value).toBe('21.5')
    expect(get('pet-upper-apply').attributes('disabled')).toBeDefined()
    await get('pet-upper').setValue('15')
    mockViewer.connectionState.value = 'disconnected'
    await nextTick()
    expect(get('pet-offline').isVisible()).toBe(true)
    await get('sheet-tab-color').trigger('click')
    expect(get('fusion-pseudocolor').attributes('disabled')).toBeDefined()
    await get('fusion-pseudocolor').trigger('click')
    await get('sheet-tab-fusionPet').trigger('click')
    mockViewer.connectionState.value = 'connected'
    await nextTick()
    expect((get('pet-upper').element as HTMLInputElement).value).toBe('21.5')
    mockViewer.__setActiveTab({ ...tab, petInfo: {
      ...tab.petInfo!, autoWindowMax: null, unitOptions: [{ unit: 'SUVbw', label: 'g/ml (SUVbw)', available: true }]
    } })
    await nextTick()
    await get('sheet-tab-color').trigger('click')
    await get('fusion-open-pet-display').trigger('click')
    expect(get('fusion-pet-display-reset').attributes('disabled')).toBeDefined()
    await get('fusion-pet-display-reset').trigger('click')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
  })

  it('keeps unavailable SUV disabled for mobile fusion and never invents a quantitative unit', async () => {
    const { tab, get, wrapper, open } = openFusionDisplayFixture()
    const info = {
      ...tab.petInfo!, petUnit: 'source', quantitative: false,
      unitOptions: [
        { unit: 'source', label: 'Counts', available: true, autoWindowMax: 55000 },
        { unit: 'SUVbw', label: 'SUVbw', available: false, reason: 'No weight' }
      ]
    }
    const next = { ...tab, petInfo: info, fusionInfo: { ...tab.fusionInfo!, petUnit: 'source', petWindowMax: 55000 } }
    mockViewer.__setActiveTab(next)
    await nextTick()
    await open()
    expect(get('pet-unit-source').text()).toBe('Counts')
    expect(get('pet-unit-SUVbw').attributes('disabled')).toBeDefined()
    await get('pet-unit-SUVbw').trigger('click')
    for (const bad of [{ ...info, seriesId: 'another-pet' }, { ...info, unitOptions: [] }, { ...info, petUnit: 'SUVbw' }, null]) {
      mockViewer.__setActiveTab({ ...next, petInfo: bad })
      await nextTick()
      expect(wrapper.find('[data-testid="mobile-pet-upper"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="mobile-fusion-pet-display-reset"]').exists()).toBe(false)
    }
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
  })

  it('renders mobile PET/CT fusion and forwards registration actions', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })
    ]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab())

    const wrapper = mountShell()

    expect(wrapper.find('[data-testid="mobile-fusion-stub"]').exists()).toBe(true)
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('fusion-overlay-ax')

    const toolbarRows = wrapper.findAll('.mobile-shell__toolbar-row')
    const primaryToolbarIds = toolbarRows[0].findAll('button').map((button) => button.attributes('data-testid'))
    const secondaryToolbarIds = toolbarRows[1].findAll('button').map((button) => button.attributes('data-testid'))
    const toolbarTestIds = [...primaryToolbarIds, ...secondaryToolbarIds]
    expect(primaryToolbarIds).toEqual([
      'mobile-tool-window',
      'mobile-tool-pan',
      'mobile-tool-zoom',
      'mobile-tool-scroll',
      'mobile-tool-fusion'
    ])
    expect(secondaryToolbarIds).toEqual([
      'mobile-tool-measure',
      'mobile-tool-annotate',
      'mobile-more-button',
      'mobile-tool-reset'
    ])
    expect(toolbarTestIds).not.toContain('mobile-tool-export')
    expect(toolbarTestIds).not.toContain('mobile-tool-tag')
    expect(toolbarTestIds).not.toContain('mobile-tool-color')

    await wrapper.get('[data-testid="stub-fusion-pet"]').trigger('click')
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('fusion-pet-ax')

    await wrapper.get('[data-testid="stub-fusion-drag"]').trigger('click')
    expect(mockViewer.handleFusionRegistrationDrag).toHaveBeenCalledWith({
      viewportKey: 'fusion-overlay-ax',
      phase: 'move',
      subOpType: 'translate',
      deltaX: 3,
      deltaY: 4
    })

    expect(wrapper.find('[data-testid="mobile-tool-reset"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-tool-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'reset' })
    mockViewer.triggerViewAction.mockClear()

    await wrapper.get('[data-testid="mobile-tool-measure"]').trigger('click')
    expect(mockViewer.setActiveOperation.mock.calls.map(([operation]) => operation)).toContain('measure:line')
    expect(wrapper.find('[data-testid="mobile-tool-measure-line"]').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-tool-annotate"]').trigger('click')
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}annotate:arrow`)
    expect(wrapper.get('[data-testid="mobile-tool-annotate"]').classes()).toContain('mobile-shell__tool--active')

    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-export"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-tag"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-sheet-tab-color"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-sheet-tab-export"]').trigger('click')
    expect(wrapper.findAll('[data-testid="mobile-export-format"]')).toHaveLength(import.meta.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 3 : 2)
    expect(wrapper.findAll('[data-testid="mobile-export-format"]').map(item => item.text()).join(',')).not.toMatch(/DICOM SR|GSPS/)
    const secondaryCapture = wrapper.findAll('[data-testid="mobile-export-format"]').find(row => row.text().includes('DICOM SC'))
    expect(secondaryCapture?.text()).toMatch(/二次采集.*患者信息|Snapshot.*patient/i)
    await wrapper.get('.mobile-shell__sheet-close').trigger('click')

    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-tool-back"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-fusionRegistrationToggle"]').exists()).toBe(true)
    expect(wrapper.get("[data-testid='mobile-tool-fusionRegistrationToggle']").text()).toContain("crosshair")
    expect(wrapper.find('[data-testid="mobile-tool-fusionRegistrationTranslate"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationTranslate"]').classes()).toContain('mobile-shell__inline-tool')
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationTranslate"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="mobile-tool-fusionRegistrationRotate"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-fusionRegistrationReset"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-fusionRegistrationSave"]').exists()).toBe(true)
    expect(wrapper.findAll('.mobile-shell__inline-tool--active')).toHaveLength(0)
    expect(wrapper.findAll('.mobile-shell__tool--active')).toHaveLength(1)
    expect(wrapper.get('[data-testid="mobile-tool-fusion"]').classes()).toContain('mobile-shell__tool--active')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: true })

    await wrapper.get('[data-testid="mobile-tool-fusionRegistrationToggle"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: true })

    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationToggle"]').classes()).toContain('mobile-shell__inline-tool--warm')
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationTranslate"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationTranslate"]').classes()).toContain('mobile-shell__inline-tool--active')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-fusionRegistrationRotate"]').trigger('click')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect(wrapper.findAll('.mobile-shell__inline-tool--active')).toHaveLength(1)
    expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationRotate"]').classes()).toContain('mobile-shell__inline-tool--active')
    await wrapper.get('[data-testid="mobile-tool-fusionRegistrationReset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionRegistrationReset' })
    await wrapper.get('[data-testid="mobile-tool-fusionRegistrationSave"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionRegistrationSave' })
    expect(wrapper.find('[data-testid="mobile-tool-color"]').exists()).toBe(false)

    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-more-button"]').exists()).toBe(true)
  })

  it('stops PET/CT registration but keeps its submenu accessible when selecting window', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })
    ]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: true }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
    mockViewer.triggerViewAction.mockClear()

    await wrapper.get('[data-testid="mobile-tool-window"]').trigger('click')

    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.window}`)
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(true)
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: false })
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))
    await nextTick()
    expect(wrapper.findAll('.mobile-shell__tool--active')).toHaveLength(1)
    expect(wrapper.get('[data-testid="mobile-tool-window"]').classes()).toContain('mobile-shell__tool--active')
    expect(wrapper.get('[data-testid="mobile-tool-fusion"]').classes()).not.toContain('mobile-shell__tool--active')
  })

  it.each(['window', 'pan', 'zoom', 'scroll'])('also stops manual fusion for %s after backing out of the submenu', async key => {
    mockViewer.seriesList.value = [createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))
    const wrapper = mountShell()
    try {
      const tap = (tool: string) => wrapper.get('[data-testid="mobile-tool-' + tool + '"]').trigger('click')
      await tap('window')
      await tap('fusion')
      await tap('fusionRegistrationToggle')
      mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: true }))
      await nextTick()
      await tap('fusionRegistrationRotate')
      const buttons = () => wrapper.findAll('.mobile-shell__tool--active').map(b => b.attributes('data-testid'))
      expect(buttons()).toEqual(['mobile-tool-fusion'])
      await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
      expect(buttons()).toEqual(['mobile-tool-fusion'])
      await tap('fusion')
      expect(wrapper.get('[data-testid="mobile-tool-fusionRegistrationRotate"]').classes()).toContain('mobile-shell__inline-tool--active')
      await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
      mockViewer.triggerViewAction.mockClear()
      await tap(key)
      expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: false })
      mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))
      await nextTick()
      expect(buttons()).toEqual(['mobile-tool-' + key])
    } finally { wrapper.unmount() }
  })

  it('relinquishes the annotation tool when enabling fusion controls', async () => {
    mockViewer.seriesList.value = [createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-tool-annotate"]').trigger('click')
      await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
      mockViewer.setActiveOperation.mockClear()
      await wrapper.get('[data-testid="mobile-tool-fusionRegistrationToggle"]').trigger('click')
      expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(STACK_OPERATION_PREFIX + VIEW_OPERATION_TYPES.scroll)
    } finally { wrapper.unmount() }
  })

  it('exits enabled PET/CT registration when selecting ordinary primary tools', async () => {
    for (const tool of [
      { key: 'pan', operation: VIEW_OPERATION_TYPES.pan },
      { key: 'zoom', operation: VIEW_OPERATION_TYPES.zoom },
      { key: 'scroll', operation: VIEW_OPERATION_TYPES.scroll }
    ]) {
      mockViewer.seriesList.value = [
        createSeries({ seriesId: 'ct-series', modality: 'CT' }),
        createSeries({ seriesId: 'pet-series', modality: 'PT' })
      ]
      mockViewer.selectedSeriesId.value = 'ct-series'
      mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: true }))
      mockViewer.triggerViewAction.mockClear()
      mockViewer.setActiveOperation.mockClear()

      const wrapper = mountShell()
      await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
      mockViewer.triggerViewAction.mockClear()

      await wrapper.get(`[data-testid="mobile-tool-${tool.key}"]`).trigger('click')

      expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: false })
      expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${tool.operation}`)
      // The stub records the command but does not clear the registration flag.
      // Until the workspace accepts it the button must describe the effective drag.
      expect(wrapper.get('[data-testid="mobile-tool-fusion"]').classes()).toContain('mobile-shell__tool--active')
      mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))
      await nextTick()
      expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
      expect(wrapper.get(`[data-testid="mobile-tool-${tool.key}"]`).classes()).toContain('mobile-shell__tool--active')
      wrapper.unmount()
    }
  })

  it('exits enabled PET/CT registration before opening measurement tools', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })
    ]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: true }))
    mockViewer.triggerViewAction.mockClear()
    mockViewer.setActiveOperation.mockClear()

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
    mockViewer.triggerViewAction.mockClear()

    await wrapper.get('[data-testid="mobile-tool-measure"]').trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: false })
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith('measure:line')
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(true)
  })

  it('closes PET/CT registration submenu without sending disable when registration is not enabled', async () => {
    mockViewer.seriesList.value = [
      createSeries({ seriesId: 'ct-series', modality: 'CT' }),
      createSeries({ seriesId: 'pet-series', modality: 'PT' })
    ]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createFusionTab({ fusionManualRegistration: false }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-fusion"]').trigger('click')
    mockViewer.triggerViewAction.mockClear()

    await wrapper.get('[data-testid="mobile-tool-zoom"]').trigger('click')

    expect(mockViewer.triggerViewAction).not.toHaveBeenCalledWith({ action: 'fusionManualRegistration', enabled: false })
    expect(mockViewer.setActiveOperation).toHaveBeenLastCalledWith(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.zoom}`)
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-tool-zoom"]').classes()).toContain('mobile-shell__tool--active')
  })

  it('distinguishes an unconfirmed phase from the image and locks image actions until it settles', async () => {
    mockViewer.seriesList.value = [createSeries(), createSeries({ seriesId: 'phase-2' }), createSeries({ seriesId: 'phase-3' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const tab = createFourDTab('series-1', { fourDPhaseIndex: 2, fourDPhaseCache: { 2: { status: 'loading' } } })
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    const get = (id: string) => wrapper.get(`[data-testid="${id}"]`)
    expect(get('mobile-four-d-phase-panel').get('strong').text()).toBe('2 / 4')
    expect(get('mobile-four-d-phase-range').attributes('aria-valuetext')).toContain('显示 2')
    expect(get('mobile-four-d-phase-range').attributes('aria-valuetext')).toContain('请求 3')
    expect(get('mobile-four-d-phase-range').attributes('disabled')).toBeUndefined()
    for (const id of ['mobile-slice-range', 'mobile-slice-play', 'mobile-four-d-phase-play', 'mobile-tool-measure', 'mobile-more-button']) {
      expect(get(id).attributes('disabled'), id).toBeDefined()
    }
    await get('mobile-four-d-phase-play').trigger('click')
    expect(mockViewer.handleFourDPlaybackChange).not.toHaveBeenCalled()
    mockViewer.__setActiveTab({ ...tab, viewportViewIds: { 'mpr-ax': 'mixed' } })
    await flushPromises()
    expect(get('mobile-four-d-phase-panel').get('strong').text()).toBe('— / 4')
    expect(get('mobile-four-d-phase-range').attributes('aria-valuetext')).toContain('未确认')
    const ids = { 'mpr-ax': 'next-ax', 'mpr-cor': 'next-cor', 'mpr-sag': 'next-sag' }
    mockViewer.__setActiveTab({ ...tab, viewportViewIds: ids, fourDPhaseViewIds: { 2: ids }, fourDPhaseCache: { 2: { status: 'ready' } } })
    await flushPromises()
    expect(get('mobile-four-d-phase-panel').get('strong').text()).toBe('3 / 4')
    expect(get('mobile-four-d-phase-play').attributes('disabled')).toBeUndefined()
    await get('mobile-more-button').trigger('click')
    await get('mobile-sheet-tab-tag').trigger('click')
    await get('mobile-open-tag').trigger('click')
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('phase-3', 'Tag', { useHangingProtocol: false })
  })

  it.each(['zh-CN', 'en-US'])('identifies an acquired phase by its parent and displays the phase number in tags (%s)', async locale => {
    mockLocale.value = locale
    const parent = createSeries({ isFourDSeries: true, fourDPhaseCount: 4, seriesDescription: 'Respiration',
      sourceRevision: 'first', patientName: 'Original' })
    mockViewer.seriesList.value = [parent]
    const tab = createFourDTab(parent.seriesId, { sourceRevision: 'first' })
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    const heading = wrapper.get('[data-testid="mobile-title-series-button"]')
    expect(heading.text()).toContain('Original')
    mockViewer.__setActiveTab(createTagTab('phase-2', { tagParentSeriesId: parent.seriesId, tagPhaseIndex: 1,
      sourceRevision: 'first', title: 'unsafe-display-id' }))
    await nextTick()
    expect(heading.text()).toContain('Original')
    expect(heading.text()).not.toContain('unsafe-display-id')
    expect(wrapper.get('.mobile-shell__tag-header').text()).toContain(locale === 'zh-CN' ? '时相 2' : 'Phase 2')
    mockViewer.seriesList.value = [{ ...parent, sourceRevision: 'next', patientName: 'Replacement' }]
    await nextTick()
    expect(heading.text()).not.toContain('Replacement')
    expect(wrapper.find('.mobile-shell__tag-list').exists()).toBe(false)
  })

  it('does not label a missing phase from another series as the acquisition shown in the list', () => {
    const source = createSeries({ seriesId: 'phase-1', patientName: 'Wrong origin' })
    mockViewer.seriesList.value = [source]
    mockViewer.__setActiveTab(createFourDTab(source.seriesId))
    const wrapper = mountShell()
    expect(wrapper.get('[data-testid="mobile-title-series-button"]').text()).toContain('序列不可用')
  })

  it('opens the displayed virtual phase without selecting a nonexistent list row', async () => {
    const parent = createSeries({ isFourDSeries: true, fourDPhaseCount: 4, sourceRevision: 'original' })
    mockViewer.seriesList.value = [parent]
    mockViewer.selectedSeriesId.value = parent.seriesId
    mockViewer.__setActiveTab(createFourDTab(parent.seriesId, { sourceRevision: 'original' }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-tag"]').trigger('click')
    const tag = wrapper.get('[data-testid="mobile-open-tag"]')
    await tag.trigger('click')
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('phase-2', 'Tag', { useHangingProtocol: false })
    expect(mockViewer.selectSeries).not.toHaveBeenCalledWith('phase-2')
    expect(mockViewer.selectedSeriesId.value).toBe(parent.seriesId)
    mockViewer.seriesList.value = [{ ...parent, sourceRevision: 'changed' }]
    await nextTick()
    expect(tag.attributes('disabled')).toBeDefined()
    await tag.trigger('click')
    expect(mockViewer.openSeriesView).toHaveBeenCalledTimes(1)
  })

  it('opens metadata for the displayed phase even when it differs from the 4D launch row', async () => {
    mockViewer.seriesList.value = [createSeries(), createSeries({ seriesId: 'phase-2' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createFourDTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-tag"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-tag"]').trigger('click')
    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('phase-2', 'Tag', { useHangingProtocol: false })
    // Selecting a listed phase first can activate a hidden Stack tab before
    // the workspace has inspected the displayed 4D images.
    expect(mockViewer.selectSeries).not.toHaveBeenCalled()
  })

  it('uses 4D phase controls, hides plane tabs, and exposes playback in the first toolbar row', async () => {
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createFourDTab())

    const wrapper = mountShell()
    const toolbarRows = wrapper.findAll('.mobile-shell__toolbar-row')
    expect(toolbarRows[0].findAll('button').map((button) => button.attributes('data-testid'))).toEqual([
      'mobile-tool-window',
      'mobile-tool-pan',
      'mobile-tool-zoom',
      'mobile-tool-crosshair',
      'mobile-tool-play'
    ])
    expect(toolbarRows[1].findAll('button').map((button) => button.attributes('data-testid'))).not.toContain('mobile-tool-play')
    expect(wrapper.find('[data-testid="mobile-mpr-plane-tabs"]').exists()).toBe(false)

    const phaseRange = wrapper.get('[data-testid="mobile-four-d-phase-range"]')
    ;(phaseRange.element as HTMLInputElement).value = '3'
    await phaseRange.trigger('input')

    expect(mockViewer.handleFourDPhaseChange).toHaveBeenCalledWith({ tabKey: 'four-d-tab', phaseIndex: 2 })
    expect(wrapper.get('[data-testid="mobile-four-d-phase-panel"]').classes()).toContain('mobile-shell__slice-control-row')
    expect(wrapper.get('[data-testid="mobile-four-d-phase-panel"]').text()).toContain('时相')
    expect(wrapper.get('[data-testid="mobile-four-d-phase-panel"]').text()).not.toContain('4D Phase')
    expect(wrapper.get('.mobile-shell__slice-copy').text()).toContain('切片')

    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '7'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({
      viewportKey: 'mpr-ax', deltaY: 5, exact: true, onFourDScrollRejected: expect.any(Function)
    })
    mockViewer.handleViewportWheel.mockClear()

    await wrapper.get('[data-testid="mobile-tool-play"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-four-d-phase-play"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-playback-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-playback-fps-slider"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-playback-toggle"]').exists()).toBe(true)
    expect(wrapper.findAll('button[data-testid^="mobile-inline-playback-fps-"]')).toHaveLength(0)

    await wrapper.get('[data-testid="mobile-four-d-phase-play"]').trigger('click')
    expect(mockViewer.handleFourDPlaybackChange).toHaveBeenCalledWith({ tabKey: 'four-d-tab', isPlaying: true })
    expect(wrapper.get('[data-testid="mobile-tool-play"]').classes()).toContain('mobile-shell__tool--active')
    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
  })

  it('unlocks phase navigation when a 4D preload fails before the playback service starts', async () => {
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createFourDTab())
    let fail!: (sent: boolean) => void
    const request = new Promise<boolean>(resolve => { fail = resolve })
    mockViewer.handleFourDPlaybackChange.mockReturnValueOnce(request).mockResolvedValueOnce(true)
    const wrapper = mountShell()
    const play = wrapper.get('[data-testid="mobile-four-d-phase-play"]')
    const slider = wrapper.get('[data-testid="mobile-four-d-phase-range"]')
    await play.trigger('click')
    expect(slider.attributes('disabled')).toBeDefined()
    fail(false)
    await flushPromises()
    expect(wrapper.find('[data-testid="mobile-four-d-loading"]').exists()).toBe(false)
    expect(play.attributes('disabled')).toBeUndefined()
    expect(slider.attributes('disabled')).toBeUndefined()
    await play.trigger('click')
    await flushPromises()
    expect(mockViewer.handleFourDPlaybackChange).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="mobile-four-d-loading"]').exists()).toBe(true)
    mockViewer.__setActiveTab(createFourDTab('series-1', { fourDIsPlaying: true }))
    await flushPromises()
    expect(wrapper.find('[data-testid="mobile-four-d-loading"]').exists()).toBe(false)
    expect(play.attributes('disabled')).toBeUndefined()
  })

  it('ignores a late refused start from a different 4D tab', async () => {
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createFourDTab())
    let fail!: (sent: boolean) => void
    mockViewer.handleFourDPlaybackChange
      .mockReturnValueOnce(new Promise<boolean>(resolve => { fail = resolve })).mockResolvedValueOnce(true)
    const wrapper = mountShell()
    const play = () => wrapper.get('[data-testid="mobile-four-d-phase-play"]')
    await play().trigger('click')
    mockViewer.activeTabKey.value = 'new-tab'
    mockViewer.__setActiveTab(createFourDTab('series-1', { key: 'new-tab' }))
    await flushPromises()
    await play().trigger('click')
    fail(false)
    await flushPromises()
    expect(mockViewer.handleFourDPlaybackChange).toHaveBeenLastCalledWith({ tabKey: 'new-tab', isPlaying: true })
    expect(wrapper.find('[data-testid="mobile-four-d-loading"]').exists()).toBe(true)
  })

  it('localizes mobile 4D phase and slice labels in English', () => {
    mockLocale.value = 'en-US'
    mockViewer.seriesList.value = [createSeries({ fourDPhaseCount: 4, isFourDSeries: true })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createFourDTab())

    const wrapper = mountShell()

    expect(wrapper.get('[data-testid="mobile-four-d-phase-panel"]').text()).toContain('Phase')
    expect(wrapper.get('[data-testid="mobile-four-d-phase-panel"]').text()).not.toContain('4D Phase')
    expect(wrapper.get('.mobile-shell__slice-copy').text()).toContain('Slice')
  })

  it.each(['CT', 'MR'])('confirms the thickness from each painted %s MPR plane, never from the request', async (modality) => {
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab())
    const wrapper = mountShell()
    const indicator = () => wrapper.get('[data-testid="mobile-mpr-projection"]')
    const trigger = () => indicator().trigger('click')
    const pick = (mm: number) => wrapper.get(`[data-testid="mobile-mpr-slab-${mm}"]`).trigger('click')
    await trigger()
    await pick(10)
    const config = { enabled: true, algorithm: 'maximum', viewports: {
      'mpr-ax': { thickness: 10 }, 'mpr-cor': { thickness: 10 }, 'mpr-sag': { thickness: 10 }
    } }
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith({ action: 'mprMipConfig', config, actionType: 'end' })
    const tab = mockViewer.activeTab.value!
    tab.mprMipConfig = config as ViewerTabItem['mprMipConfig']
    const paint = async (key: string, source: string) => {
      wrapper.getComponent({ name: 'MobileMprViewport' }).vm.$emit('projectionFrame', key, source)
      await nextTick()
    }
    tab.viewportProjections = {
      'mpr-ax': { source: 'blob:ax', algorithm: 'maximum', thickness: 10 },
      'mpr-cor': { source: 'blob:cor', algorithm: 'slice', thickness: 0 }
    }
    await paint('mpr-ax', 'blob:old')
    expect(indicator().text()).not.toContain('10')
    Object.assign(tab.viewportProjections['mpr-ax']!, { provisional: true })
    await paint('mpr-ax', 'blob:ax')
    expect(indicator().text()).toContain('10 mm')
    expect(indicator().attributes('aria-busy')).toBe('true')
    Object.assign(tab.viewportProjections['mpr-ax']!, { provisional: false })
    await paint('mpr-ax', 'blob:ax')
    expect(indicator().attributes('aria-busy')).toBe('false')
    await paint('mpr-cor', 'blob:cor')
    await wrapper.get('[data-testid="mobile-mpr-plane-mpr-cor"]').trigger('click')
    expect(indicator().text()).not.toContain('10')
    await wrapper.get('[data-testid="mobile-mpr-plane-mpr-ax"]').trigger('click')
    await trigger()
    expect(wrapper.get('[data-testid="mobile-mpr-slab-10"]').attributes('aria-pressed')).toBe('true')
    await pick(0)
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'mprMipConfig', config: expect.objectContaining({ enabled: false })
    }))
    expect(indicator().text()).toContain('10 mm')
    tab.viewportImages!['mpr-ax'] = 'blob:single'
    tab.viewportProjections['mpr-ax'] = { source: 'blob:single', algorithm: 'slice', thickness: 0 }
    await paint('mpr-ax', 'blob:single')
    expect(indicator().text()).not.toContain('10')
    await paint('mpr-ax', 'blob:ax')
    expect(indicator().text()).not.toContain('10')
    mockViewer.__setActiveTab(createMprTab('series-2'))
    await nextTick()
    expect(wrapper.find('[data-testid="mobile-mpr-projection"]').exists()).toBe(false)
  })

  it.each(['PT','XA', ''])('does not offer a CT or MR slab on %s', (modality) => {
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.__setActiveTab(createMprTab())
    expect(mountShell().find('[data-testid="mobile-mpr-projection"]').exists()).toBe(false)
  })

  it('uses the active MPR plane for plane switches and slice slider deltas', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1'))

    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-play"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-tool-play"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-inline-playback-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-inline-playback-fps-slider"]').exists()).toBe(true)
    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')

    await wrapper.get('[data-testid="mobile-mpr-plane-mpr-cor"]').trigger('click')

    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('mpr-cor')

    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '7'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'mpr-cor', deltaY: 3, exact: true })
  })

  it('syncs the active MPR plane when the MPR viewport emits a thumbnail switch', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="stub-mpr-cor"]').trigger('click')

    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('mpr-cor')

    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    ;(slider.element as HTMLInputElement).value = '7'
    await slider.trigger('input')
    await slider.trigger('pointerup')

    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'mpr-cor', deltaY: 3, exact: true })
  })

  it('keeps MR MPR measurements but hides CT threshold segmentation', async () => {
    mockViewer.seriesList.value = [createSeries({ modality: 'MR' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1'))
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-measure"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-segmentation"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['remote', 'numeric'] as const)('only opens segmentation on a painted %s primary MPR plane', async mode => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const config = { ...inlineThresholdConfig(), supportsDataVersionCheck: true }
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const version = ref<string>()
    for (const plane of ['ax', 'cor']) {
      panes.push(registerPresentedExportPane({
        matches: (viewId, key) => viewId === 'view-' + plane && key === 'mpr-' + plane,
        readIdentity: () => {
          const dataVersion = plane === 'ax' ? version.value : keyVersion
          return dataVersion ? { mode, dataVersion, frameId: 'shown-' + plane } : null
        },
        read: () => null, readNumericCorners: () => null
      }))
    }
    const wrapper = mountShell()
    const open = () => wrapper.get<HTMLButtonElement>('[data-testid="mobile-tool-segmentation"]')
    try {
      mockViewer.triggerViewAction.mockClear()
      expect(open().element.disabled).toBe(true)
      await open().trigger('click')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      version.value = secondVersion
      await nextTick()
      expect(open().element.disabled).toBe(true)
      version.value = keyVersion
      await nextTick()
      expect(open().element.disabled).toBe(false)
      await open().trigger('click')
      expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
        action: 'mprSegmentation', segmentationConfig: expect.objectContaining({ enabled: true })
      }))
    } finally { wrapper.unmount() }
  })

  it.each(['remote', 'numeric'] as const)('keeps the minus-key draft across a %s repaint of the same volume', async mode => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const config = { ...inlineThresholdConfig(), supportsDataVersionCheck: true }
    Object.assign(config.thresholdRegions[0]!, { thresholdHu: -100.25, thresholdValue: -100.25, upperThreshold: -100 })
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const volume = ref<string | null>(keyVersion)
    panes.push(registerPresentedExportPane({
      matches: (viewId, key) => viewId === 'view-ax' && key === 'mpr-ax',
      readIdentity: () => volume.value ? { mode, dataVersion: volume.value, frameId: 'ax' } : null,
      read: () => null, readNumericCorners: () => null
    }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
      const input = () => wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-threshold-input]')
      const sign = () => wrapper.get<HTMLButtonElement>('[data-testid=mpr-hu-lower-sign]')
      mockViewer.triggerViewAction.mockClear()
      input().element.value = '225.5'
      await input().trigger('input')
      expect(input().attributes('aria-invalid')).toBe('true')
      volume.value = null
      await nextTick()
      expect(sign().element.disabled).toBe(true)
      await input().trigger('blur')
      await sign().trigger('click')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      volume.value = keyVersion
      await nextTick()
      expect(input().element.value).toBe('225.5')
      expect(sign().element.disabled).toBe(false)
      await sign().trigger('click')
      expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
      expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
        actionType: 'end', segmentationConfig: expect.objectContaining({
          thresholdRegions: [expect.objectContaining({ thresholdHu: -225.5, upperThreshold: -100 })]
        })
      }))
    } finally { wrapper.unmount() }
  })

  it.each(['threshold', 'depth', 'cutoff', 'reconnect'] as const)('ignores delayed %s completion after the target or connection changed', async field => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const config = { ...inlineThresholdConfig(), supportsDataVersionCheck: true }
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    panes.push(registerPresentedExportPane({
      matches: (viewId, key) => viewId === 'view-ax' && key === 'mpr-ax',
      readIdentity: () => ({ mode: 'remote', dataVersion: keyVersion, frameId: 'ax' }),
      read: () => null, readNumericCorners: () => null
    }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
      const control = () => wrapper.get<HTMLInputElement>(`[data-testid=mobile-segmentation-${field === 'depth' ? 'depth' : 'threshold'}-input]`)
      const input = control()
      mockViewer.triggerViewAction.mockClear()
      input.element.value = '24'
      await input.trigger('input')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      if (field === 'reconnect') {
        mockViewer.connectionState.value = 'disconnected'
        await nextTick()
        expect(control().element.disabled).toBe(true)
        mockViewer.connectionState.value = 'connected'
        await nextTick()
        await input.trigger('change')
        expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
        expect(control().element.disabled).toBe(false)
        expect(control().element.valueAsNumber).toBe(300)
        return
      }
      const moved = structuredClone(config)
      moved.clientRevision += 1
      if (field === 'cutoff') Object.assign(moved.thresholdRegions[0]!, { thresholdHu: 17, thresholdValue: 17 })
      else moved.thresholdRegions[0]!.box.centerWorld = [13, 5, 7]
      mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: moved }))
      await nextTick()
      await input.trigger('change')
      const action = mockViewer.triggerViewAction.mock.calls.at(-1)?.[0]
      if (action && field !== 'cutoff') expect(action.segmentationConfig.thresholdRegions[0].box.centerWorld).toEqual([13, 5, 7])
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      expect(control().element.valueAsNumber).toBe(field === 'depth' ? 10 : field === 'cutoff' ? 17 : 300)
    } finally { wrapper.unmount() }
  })

  it.each(['threshold', 'depth'] as const)('keeps a %s draft in the compact controls and drops it on replacement', async field => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const config = { ...inlineThresholdConfig(), supportsDataVersionCheck: true }
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const version = ref<string | null>(keyVersion)
    panes.push(registerPresentedExportPane({
      matches: (id, key) => id === 'view-ax' && key === 'mpr-ax',
      readIdentity: () => version.value ? { mode: 'remote', dataVersion: version.value, frameId: 'ax' } : null,
      read: () => null, readNumericCorners: () => null
    }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
      const control = (kind: string) => wrapper.get<HTMLInputElement>(`[data-testid=mobile-segmentation-${field}-${kind}]`)
      const input = control('input')
      const original = input.element.value
      mockViewer.triggerViewAction.mockClear()
      input.element.value = '24'
      await input.trigger('input')
      expect(control('slider').element.valueAsNumber).toBe(24)
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      version.value = null
      await nextTick()
      for (const kind of ['input', 'slider']) expect(control(kind).element.disabled).toBe(true)
      expect(wrapper.get<HTMLButtonElement>('[data-testid=mpr-hu-lower-sign]').element.disabled).toBe(true)
      version.value = secondVersion
      await nextTick()
      await input.trigger('change')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
      expect(control('input').element.value).toBe(original)
      expect(control('input').element.disabled).toBe(false)
      control('input').element.value = '25'
      await control('input').trigger('input')
      await control('input').trigger('blur')
      expect(mockViewer.triggerViewAction.mock.calls.map(([change]) => change.actionType)).toEqual(['end'])
    } finally { wrapper.unmount() }
  })

  it.each(['numeric', 'remote'] as const)('keeps an empty %s tool selectable while the main pane repaints', async mode => {
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    const config = { ...inlineThresholdConfig(), selectedRegionId: null, thresholdRegions: [], supportsDataVersionCheck: true }
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const version = ref<string | null>(keyVersion)
    for (const plane of ['ax', 'cor']) {
      panes.push(registerPresentedExportPane({
        matches: (viewId, key) => viewId === 'view-' + plane && key === 'mpr-' + plane,
        readIdentity: () => {
          const dataVersion = plane === 'ax' ? version.value : keyVersion
          return dataVersion ? { mode, dataVersion, frameId: 'shown-' + plane } : null
        },
        read: () => null, readNumericCorners: () => null
      }))
    }
    const wrapper = mountShell()
    const open = () => wrapper.get<HTMLButtonElement>('[data-testid="mobile-tool-segmentation"]')
    try {
      expect(open().element.disabled).toBe(false)
      version.value = secondVersion
      await nextTick()
      expect(open().element.disabled).toBe(true)
      version.value = keyVersion
      await nextTick()
      mockViewer.triggerViewAction.mockClear()
      version.value = null
      await nextTick()
      expect(open().element.disabled).toBe(false)
      await open().trigger('click')
      expect(mockViewer.triggerViewAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        action: 'mprSegmentation', actionType: 'local',
        segmentationConfig: expect.objectContaining({ enabled: true, thresholdRegions: [] })
      }))
      expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}segmentation:threshold`)
    } finally { wrapper.unmount() }
  })

  function inlineThresholdConfig(): MprSegmentationConfig {
    return {
      enabled: false,
      clientRevision: 1,
      selectedRegionId: 'r1',
      selectedVoi: false,
      selectedVoiId: null,
      thresholdRegions: [
        {
          id: 'r1',
          enabled: true,
          label: '',
          thresholdHu: 300,
          thresholdMode: 'hu',
          thresholdPercentile: 80,
          color: '#ff4df8',
          box: {
            centerWorld: [0, 0, 0],
            rowWorld: [1, 0, 0],
            colWorld: [0, 1, 0],
            normalWorld: [0, 0, 1],
            widthMm: 20,
            heightMm: 20,
            depthMm: 10,
            sourceViewport: 'mpr-ax'
          },
          stats: null
        }
      ],
      voiSpheres: [],
      voiSphere: null
    }
  }

  it.each([
    { modality: 'CT', mode: 'hu', label: 'HU', start: 170, next: 481, min: -1024, step: 1 },
    { modality: 'CT', mode: 'percentile', label: '%', start: 80, next: 21.5, min: 0, step: 0.5 },
    { modality: 'PT', mode: 'percentMax', label: '%', start: 42.5, next: 35.5, min: 0, step: 0.5 },
    { modality: 'CT', mode: 'percentMax', label: '%', start: 42.5, next: 35.5, min: 0, step: 0.5 },
    { modality: 'PT', mode: 'absolute', label: 'SUVbw', start: 1.75, next: 2.45, min: 0, step: 0.01 },
    { modality: 'PET', mode: 'absolute', label: 'Bq/ml', start: 4100.25, next: 6920.12, min: 0, step: 0.01 }
  ] as const)('uses the active $modality $mode threshold for inline segmentation', async ({ modality, mode, label, start, next, min, step }) => {
    const config = inlineThresholdConfig()
    const pet = modality !== 'CT'
    config.intensityContext = { modality, label: pet && label === '%' ? 'SUVbw' : label, quantitative: true }
    const region = config.thresholdRegions[0]!
    region.thresholdMode = mode
    region.thresholdPercentMax = 42.5
    region.thresholdValue = mode === 'absolute' ? start : 170
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
    const slider = wrapper.get<HTMLInputElement>('[data-testid="mobile-segmentation-threshold-slider"]')
    const input = wrapper.get<HTMLInputElement>('[data-testid="mobile-segmentation-threshold-input"]')
    const control = wrapper.get('[data-testid="mobile-segmentation-threshold-control"]')
    expect(control.find('span').text()).toBe(label)
    for (const field of [slider, input]) {
      expect(field.element.valueAsNumber).toBeCloseTo(start, 5)
      expect(field.element.min).toBe(String(min))
      expect(field.element.step).toBe(String(step))
      expect(Number(field.element.max)).toBeGreaterThanOrEqual(next)
      expect(field.attributes('aria-label')).toContain(label)
      if (mode === 'percentMax') {
        expect(field.attributes('aria-label')).toContain('最大')
      }
      mockViewer.triggerViewAction.mockClear()
      field.element.valueAsNumber = next
      for (const action of ['input', 'change'] as const) {
        await field.trigger(action)
        if (action === 'input') {
          expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
          expect(input.element.valueAsNumber).toBeCloseTo(next, 5)
          continue
        }
        expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
        expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith(expect.objectContaining({
          action: 'mprSegmentation',
          actionType: 'end',
          segmentationConfig: expect.objectContaining({
            thresholdRegions: [expect.objectContaining({
              id: 'r1',
              thresholdMode: mode,
              thresholdPercentMax: label === '%' ? next : 42.5,
              thresholdPercentile: label === '%' ? next : 80,
              ...(label === '%' ? { thresholdValue: 170 } : { thresholdValue: next, thresholdHu: next }),
              stats: null
            })]
          })
        }))
      }
    }
    wrapper.unmount()
  })

  it.each(['CBCT', 'OT', 'MR', 'NM', ''])('hides CT and PET threshold tools for %s MPR', async modality => {
    mockViewer.seriesList.value = [createSeries({ modality })]
    mockViewer.__setActiveTab(createMprTab('series-1', { seriesModality: modality }))
    const wrapper = mountShell()
    expect(wrapper.find('[data-testid="mobile-tool-segmentation"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses the PET unit label and keeps CT analysis controls out of PET details', async () => {
    const config = inlineThresholdConfig()
    config.intensityContext = { modality: 'PT', unit: 'kBqml', label: 'kBq/ml', quantitative: true }
    Object.assign(config.thresholdRegions[0]!, { thresholdMode: 'absolute', thresholdValue: 0.5 })
    mockViewer.seriesList.value = [createSeries({ modality: 'PT' })]
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
    expect(wrapper.get('[data-testid="mobile-segmentation-threshold-input"]').attributes('aria-label')).toContain('kBq/ml')
    await wrapper.get('[data-testid="mobile-tool-segmentation-details"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-batch"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-segmentation-panel"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('leaves a PET maximum relative threshold intact when the numeric field is cleared', async () => {
    const config = inlineThresholdConfig()
    Object.assign(config.thresholdRegions[0]!, { thresholdMode: 'percentMax', thresholdPercentMax: 41.5 })
    mockViewer.seriesList.value = [createSeries({ modality: 'PT' })]
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
    mockViewer.triggerViewAction.mockClear()
    const input = wrapper.get<HTMLInputElement>('[data-testid="mobile-segmentation-threshold-input"]')
    input.element.value = ''
    await input.trigger('input')
    await input.trigger('change')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect(input.element.valueAsNumber).toBe(41.5)
    wrapper.unmount()
  })

  it.each([-100.0001, -100.25, 0.5, 300.75])('keeps a single CT lower limit of %s exact in the inline editor', async value => {
    const config = inlineThresholdConfig()
    config.intensityContext = { modality: 'CT', valueType: 'HU', unit: 'HU', quantitative: true }
    Object.assign(config.thresholdRegions[0]!, { thresholdMode: 'hu', thresholdHu: -450, thresholdValue: -450 })
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-threshold-input]')
    mockViewer.triggerViewAction.mockClear()
    input.element.value = String(value)
    for (const event of ['input', 'change']) {
      await input.trigger(event)
      if (event === 'input') {
        expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
        expect(input.element.valueAsNumber).toBe(value)
        continue
      }
      expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
      expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith(expect.objectContaining({
        action: 'mprSegmentation', actionType: 'end',
        segmentationConfig: expect.objectContaining({
          thresholdRegions: [expect.objectContaining({ thresholdHu: value, thresholdValue: value })]
        })
      }))
    }
    const saved = mockViewer.triggerViewAction.mock.calls.at(-1)?.[0].segmentationConfig
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: saved }))
    await wrapper.vm.$nextTick()
    expect(input.element.valueAsNumber).toBe(value)
    wrapper.unmount()
  })

  it('shows both CT bounds and accepts a negative, fractional lower bound on decimal-only keyboards', async () => {
    const config = inlineThresholdConfig()
    config.intensityContext = { modality: 'CT', valueType: 'HU', unit: 'HU', quantitative: true }
    Object.assign(config.thresholdRegions[0]!, { thresholdHu: -450, thresholdValue: -450, upperThreshold: -100 })
    mockViewer.seriesList.value = [createSeries({ modality: 'CT' })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: config }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
    const slider = wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-threshold-slider]')
    const input = wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-threshold-input]')
    mockViewer.triggerViewAction.mockClear()
    for (const v of ['-', '-1', '-10', '100.25']) {
      input.element.value = v
      await input.trigger('input')
      expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    }
    expect(input.attributes('aria-label')).toContain('-100')
    expect(wrapper.get('[data-testid=mobile-segmentation-threshold-control]').text()).toContain('≤ -100')
    expect(slider.element.max).toBe('-101')
    await wrapper.get('[data-testid=mpr-hu-lower-sign]').trigger('click')
    expect(mockViewer.triggerViewAction.mock.calls.map(([action]) => action.actionType)).toEqual(['end'])
    expect(mockViewer.triggerViewAction).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'mprSegmentation', actionType: 'end',
      segmentationConfig: expect.objectContaining({
        thresholdRegions: [expect.objectContaining({
          id: 'r1', thresholdValue: -100.25, thresholdHu: -100.25, upperThreshold: -100
        })]
      })
    }))
    wrapper.unmount()
  })

  it('bounds inline depth to the source plane and ignores blank or retired input events', async () => {
    const config = inlineThresholdConfig()
    const bounds = [-20, 20].flatMap(x => [-20, 20].flatMap(y => [-6, 6].map(z => [x, y, z])))
    mockViewer.__setActiveTab(createMprTab('series-1', {
      mprSegmentationConfig: config,
      viewportPlanes: { 'mpr-ax': { volumeBoundsWorld: bounds } } as ViewerTabItem['viewportPlanes']
    }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-depth-input]')
    const slider = wrapper.get<HTMLInputElement>('[data-testid=mobile-segmentation-depth-slider]')
    expect(input.attributes('max')).toBe('12')
    expect(slider.element.valueAsNumber).toBe(10)
    mockViewer.triggerViewAction.mockClear()
    input.element.value = ''
    await input.trigger('input')
    await input.trigger('change')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect(input.element.valueAsNumber).toBe(10)
    input.element.value = '83'
    await input.trigger('change')
    const patch = mockViewer.triggerViewAction.mock.calls.at(-1)?.[0] as { segmentationConfig: MprSegmentationConfig }
    expect(patch.segmentationConfig.thresholdRegions[0]!.box.depthMm).toBe(12)
    mockViewer.__setActiveTab(createMprTab('series-2', { key: 'other-mpr', mprSegmentationConfig: inlineThresholdConfig() }))
    await flushPromises()
    mockViewer.triggerViewAction.mockClear()
    input.element.value = '11'
    await input.trigger('change')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each(['threshold', 'depth'])('commits a mobile %s edit once even when change is missing', async field => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', { mprSegmentationConfig: inlineThresholdConfig() }))
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>(`[data-testid="mobile-segmentation-${field}-input"]`)
    const slider = wrapper.get<HTMLInputElement>(`[data-testid="mobile-segmentation-${field}-slider"]`)
    const original = input.element.value
    const changes = () => mockViewer.triggerViewAction.mock.calls.map(([action]) => action.actionType)
    mockViewer.triggerViewAction.mockClear()
    await input.trigger('input')
    await input.trigger('blur')
    expect(changes()).toEqual([])
    input.element.value = '16'
    await input.trigger('input')
    input.element.value = original
    await input.trigger('input')
    await input.trigger('blur')
    expect(changes()).toEqual(['end'])
    mockViewer.triggerViewAction.mockClear()
    slider.element.value = '25'
    await slider.trigger('input')
    await slider.trigger('pointerup')
    await slider.trigger('change')
    await slider.trigger('blur')
    expect(changes()).toEqual(['end'])
    mockViewer.triggerViewAction.mockClear()
    input.element.value = '16'
    await input.trigger('input')
    input.element.value = ''
    await input.trigger('input')
    await input.trigger('blur')
    expect(input.element.value).toBe(original)
    expect(changes()).toEqual(['end'])
    wrapper.unmount()
  })

  it('opens mobile MPR segmentation controls and forwards config updates', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createMprTab('series-1', {
      mprSegmentationConfig: inlineThresholdConfig()
    }))
    const wrapper = mountShell()
    const toolbarRows = wrapper.findAll('.mobile-shell__toolbar-row')
    expect(toolbarRows[0].findAll('button').map((button) => button.attributes('data-testid'))).toEqual([
      'mobile-tool-window',
      'mobile-tool-pan',
      'mobile-tool-zoom',
      'mobile-tool-crosshair',
      'mobile-tool-measure'
    ])
    expect(toolbarRows[1].findAll('button').map((button) => button.attributes('data-testid'))).not.toContain('mobile-tool-measure')

    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')

    expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}segmentation:threshold`)
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'mprSegmentation',
      actionType: 'end',
      segmentationConfig: expect.objectContaining({ enabled: true })
    }))
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mobile-tool-segmentation-exit"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-threshold"]').text()).toContain('阈值分割')
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-threshold"]').find('.app-icon-stub').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-voi"]').find('.app-icon-stub').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-details"]').text()).toContain('dots-vertical')
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-threshold"]').classes()).toContain('mobile-shell__inline-tool--active')
    expect(wrapper.get('.mobile-shell__toolbar').classes()).not.toContain('mobile-shell__toolbar--inline-expanded')
    expect(wrapper.get('[data-testid="mobile-inline-tool-panel"]').classes()).not.toContain('mobile-shell__inline-tool-panel--segmentation-control')
    const thresholdControl = wrapper.get('[data-testid="mobile-segmentation-threshold-control"]')
    expect(wrapper.get('.mobile-shell__viewer').element.contains(thresholdControl.element)).toBe(false)
    expect(wrapper.get('.mobile-shell__toolbar').element.contains(thresholdControl.element)).toBe(true)
    const thresholdInput = wrapper.get('[data-testid="mobile-segmentation-threshold-input"]')
    expect(thresholdInput.attributes('type')).toBe('number')
    expect(thresholdInput.attributes('inputmode')).toBe('decimal')
    expect(thresholdInput.attributes('autocomplete')).toBe('off')
    expect(thresholdInput.attributes('min')).toBe('-1024')
    expect(thresholdInput.attributes('max')).toBe('3071')
    const thresholdSlider = wrapper.get<HTMLInputElement>('[data-testid="mobile-segmentation-threshold-slider"]')
    thresholdSlider.element.value = '420'
    mockViewer.triggerViewAction.mockClear()
    await thresholdSlider.trigger('input')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect((thresholdInput.element as HTMLInputElement).valueAsNumber).toBe(420)
    await thresholdSlider.trigger('change')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'mprSegmentation',
      actionType: 'end',
      segmentationConfig: expect.objectContaining({
        selectedRegionId: 'r1',
        thresholdRegions: [expect.objectContaining({ id: 'r1', thresholdHu: 420, stats: null })]
      })
    }))
    const depthSlider = wrapper.get<HTMLInputElement>('[data-testid="mobile-segmentation-depth-slider"]')
    const depthInput = wrapper.get('[data-testid="mobile-segmentation-depth-input"]')
    expect(depthInput.attributes('type')).toBe('number')
    expect(depthInput.attributes('inputmode')).toBe('decimal')
    expect(depthInput.attributes('autocomplete')).toBe('off')
    expect(depthInput.attributes('min')).toBe('0.1')
    expect(depthInput.attributes('max')).toBe('500')
    depthSlider.element.value = '18'
    mockViewer.triggerViewAction.mockClear()
    await depthSlider.trigger('input')
    expect(mockViewer.triggerViewAction).not.toHaveBeenCalled()
    expect((depthInput.element as HTMLInputElement).valueAsNumber).toBe(18)
    await depthSlider.trigger('change')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledTimes(1)
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'mprSegmentation',
      actionType: 'end',
      segmentationConfig: expect.objectContaining({
        selectedRegionId: 'r1',
        thresholdRegions: [expect.objectContaining({
          id: 'r1',
          box: expect.objectContaining({ depthMm: 18 }),
          stats: null
        })]
      })
    }))
    await wrapper.get('[data-testid="mobile-tool-segmentation-voi"]').trigger('click')
    expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}segmentation:voi`)
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('mpr-ax')
    expect(wrapper.get('[data-testid="mobile-tool-segmentation-voi"]').classes()).toContain('mobile-shell__inline-tool--active')

    await wrapper.get('[data-testid="mobile-tool-segmentation-details"]').trigger('click')
    const segmentationPanel = wrapper.get('[data-testid="mobile-segmentation-panel"]')
    expect(segmentationPanel.attributes('data-embedded')).toBe('true')
    expect(segmentationPanel.attributes('data-mobile')).toBe('true')

    await wrapper.get('[data-testid="mobile-segmentation-config-change"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'mprSegmentation',
      actionType: 'local'
    }))

    await wrapper.get('[data-testid="mobile-segmentation-mode-change"]').trigger('click')
    expect(mockViewer.setActiveOperation).toHaveBeenCalledWith(`${STACK_OPERATION_PREFIX}segmentation:voi`)
    expect(mockViewer.setActiveViewportKey).toHaveBeenCalledWith('mpr-cor')
  })

  it('shows segmentation progress while any of the three MPR views is updating', async () => {
    mockViewer.__setActiveTab(createMprTab())
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
      await wrapper.get('[data-testid="mobile-tool-segmentation-details"]').trigger('click')
      const processing = () => wrapper.getComponent({ name: 'MprSegmentationPanel' }).props('isProcessing')
      expect(processing()).toBe(false)
      for (const key of ['mpr-ax', 'mpr-cor', 'mpr-sag'] as const) {
        mockViewer.__setActiveTab(createMprTab('series-1', {
          viewportLoadingProgress: { [key]: { viewId: 'view', phase: 'processing', progressPercent: 50, message: 'Processing' } }
        }))
        await flushPromises()
        expect(processing()).toBe(true)
        mockViewer.__setActiveTab(createMprTab())
        await flushPromises()
        expect(processing()).toBe(false)
      }
    } finally { wrapper.unmount() }
  })

  it('opens automatic segmentation from details and keeps the dialog mounted when closed', async () => {
    setCtAiEnabled(false)
    mockViewer.__setActiveTab(createMprTab())
    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-segmentation"]').trigger('click')
    await wrapper.get('[data-testid="mobile-tool-segmentation-details"]').trigger('click')
    await wrapper.get('[data-testid="mobile-segmentation-automatic"]').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(LocalAiDialog).exists()).toBe(false)
    setCtAiEnabled(true)
    await wrapper.get('[data-testid="mobile-segmentation-automatic"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('.ai-dialog').exists()).toBe(true))
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(false)
    const dialogComponent = wrapper.getComponent(LocalAiDialog)
    const dialog = wrapper.get('.ai-dialog')
    expect(dialog.attributes('aria-label')).toBe('自动分割')
    expect(wrapper.get('[data-testid="ai-start"]').attributes('disabled')).toBeDefined()
    mockLocalAiTarget.value = { viewId: 'view-cor', seriesId: 'series-1', phaseId: null, confirmed: true, editing: false }
    await flushPromises()
    expect(dialogComponent.props('target')).toEqual({ viewId: 'view-cor', seriesId: 'series-1', phaseId: null, confirmed: true, editing: false })
    mockViewer.__setActiveTab(createMprTab('series-1', { viewportLoadingProgress: { 'mpr-cor': { viewId: 'view-cor', phase: 'processing', progressPercent: 50, message: 'Processing' } } }))
    await flushPromises()
    expect(dialogComponent.props('target')?.editing).toBe(true)
    mockLocalAiTarget.value = null
    await flushPromises()
    expect(dialogComponent.props('target')).toBeNull()
    await dialog.get('button[aria-label="AI 环境"]').trigger('click')
    expect(wrapper.find('[data-testid="ai-connect"]').exists()).toBe(true)
    setCtAiEnabled(false); await flushPromises()
    expect(wrapper.find('.ai-backdrop').exists()).toBe(false)
    expect(wrapper.getComponent(LocalAiDialog).vm.$).toBe(dialogComponent.vm.$)
    wrapper.unmount()
  })

  it('opens an applied renal report from mobile details while inference stays off', async () => {
    setCtAiEnabled(true)
    mockViewer.__setActiveTab(createMprTab())
    mockLocalAiTarget.value = {viewId:'ax',seriesId:'series-1',phaseId:null,confirmed:true,editing:false}
    const source = {workspace_id:'w',series_id:'series-1',phase_id:null,data_revision:'v1'}
    const organs = ['kidney_cyst_left','kidney_cyst_right']
    const caps = vi.spyOn(localAiApi,'capabilities').mockResolvedValue({config_generation:1,engine_version:'2',devices:['cpu'],organs,model_ready:true,reason:null})
    const target = vi.spyOn(localAiApi,'target').mockResolvedValue({eligible:true,source_key:source,reason:null,collection_revision:1,submission_epoch:'e'})
    const start = vi.spyOn(localAiApi,'start').mockResolvedValue({id:'renal',workspace_id:'w',source_key:source,state:'ready',stage:'ready',error:null,
      expires_at:null,cleanup_state:'clear',result_summary:{organs,empty_organs:[],renal_lesions:[
        {mask_id:'m',side:'left',number:1,center_lps_mm:[1,2,3],volume_ml:1,voxel_count:2}]}})
    const apply = vi.spyOn(localAiApi,'apply').mockResolvedValue({id:'tx',source_key:source,mask_ids:['m']})
    const wrapper = mountShell()
    const openDetails = async () => {
      await wrapper.get('[data-testid=mobile-tool-segmentation]').trigger('click')
      await wrapper.get('[data-testid=mobile-tool-segmentation-details]').trigger('click')
    }
    try {
      await openDetails(); await wrapper.get('[data-testid=mobile-segmentation-automatic]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid=ai-task]').exists()).toBe(true))
      await wrapper.get('[data-testid=ai-task]').setValue('renal_cysts')
      await wrapper.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
      await wrapper.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
      setCtAiEnabled(false); await flushPromises()
      const counts = () => [caps,target,start,apply].map(fn => fn.mock.calls.length)
      const before = counts()
      await openDetails(); await wrapper.get('[data-testid=mobile-renal-report]').trigger('click')
      await wrapper.get('[data-testid=ai-renal-lesion] select').setValue('rejected')
      expect(wrapper.find('[data-testid=ai-start]').exists()).toBe(false)
      mockLocalAiTarget.value = {...mockLocalAiTarget.value!,phaseId:'other'}; await flushPromises()
      expect(wrapper.find('[data-testid=ai-renal-lesion]').exists()).toBe(false)
      expect(counts()).toEqual(before)
    } finally { wrapper.unmount(); for (const spy of [caps,target,start,apply]) spy.mockRestore(); setCtAiEnabled(false) }
  })

  it('applies mobile color, transform, and reset actions through focused toolbar entries', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-tool-color"]').trigger('click')
    expect(wrapper.find('[data-testid="mobile-sheet-tab-window"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-inline-tool-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-pseudocolor-reset"]').classes()).toContain('mobile-shell__footer-action')
    expect(wrapper.get('[data-testid="mobile-pseudocolor-reset"] .app-icon-stub').text()).toBe('reset')
    mockViewer.triggerViewAction.mockClear()
    await wrapper.get('[data-testid="mobile-pseudocolor-reset"]').trigger('click')
    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'pseudocolor', value: 'pseudocolor:bw' })
    expect(wrapper.find('.mobile-shell__sheet').exists()).toBe(true)

    const blackbodyPreset = wrapper.findAll('[data-testid="mobile-pseudocolor"]').find((button) => button.text().includes('BlackBody'))
    expect(blackbodyPreset).toBeTruthy()
    expect(blackbodyPreset!.find('small').exists()).toBe(false)
    mockViewer.triggerViewAction.mockClear()
    await blackbodyPreset!.trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'pseudocolor', value: 'pseudocolor:blackbody' })

    mockViewer.__setActiveTab(createMprTab())
    const mprWrapper = mountShell()
    await mprWrapper.get('[data-testid="mobile-tool-color"]').trigger('click')
    expect(mprWrapper.findAll('[data-testid="mobile-pseudocolor"]').length).toBeGreaterThan(0)
    expect(mprWrapper.find('[data-testid="mobile-pseudocolor-reset"]').exists()).toBe(true)
    mprWrapper.unmount()
    mockViewer.__setActiveTab(createStackTab())
    await flushPromises()

    await wrapper.get('[data-testid="mobile-tool-transform"]').trigger('click')
    await wrapper.get('[data-testid="mobile-tool-transform-rotate-cw90"]').trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'rotate', value: 'rotate:cw90' })

    await wrapper.get('[data-testid="mobile-inline-tool-back"]').trigger('click')
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-reset"]').trigger('click')
    const resetOptions = wrapper.findAll('[data-testid="mobile-reset-option"]')
    expect(resetOptions[1].find('.app-icon-stub').text()).toBe('reset')
    expect(resetOptions[2].find('.app-icon-stub').text()).toBe('reset')
    expect(resetOptions[3].find('.app-icon-stub').text()).toBe('reset')
    await resetOptions[0].trigger('click')

    expect(mockViewer.triggerViewAction).toHaveBeenCalledWith({ action: 'reset' })
  })

  it.each(['Stack', 'MPR'])('lets the user start %s from the end without continuously looping', async type => {
    vi.useFakeTimers()
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    const stack = type === 'Stack'
    const tab = stack ? createStackTab('series-1', { sliceLabel: '3 / 3' }) : createMprTab('series-1', {
      viewportSliceLabels: { 'mpr-ax': '3 / 3', 'mpr-cor': '2 / 3', 'mpr-sag': '2 / 3' }
    })
    mockViewer.activeTabKey.value = tab.key
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    try {
      const play = wrapper.get('[data-testid="mobile-slice-play"]')
      expect(play.attributes('aria-label')).toMatch(/从头|Replay/)
      await play.trigger('click')
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({
        viewportKey: stack ? 'single' : 'mpr-ax', deltaY: -2, exact: true
      })
      vi.advanceTimersByTime(1250)
      expect(mockViewer.handleViewportWheel.mock.calls.map(([payload]) => payload.deltaY)).toEqual([-2, 1, 1])
      await nextTick()
      expect(play.classes()).not.toContain('mobile-shell__slice-play--active')
    } finally {
      wrapper.unmount()
    }
  })

  it('releases a range draft even when the image arrived before change and then playback starts', async () => {
    vi.useFakeTimers()
    const slice = (n: number) => mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: n + ' / 9' }))
    slice(3)
    const wrapper = mountShell()
    try {
      const control = wrapper.get<HTMLInputElement>('[data-testid="mobile-slice-range"]')
      control.element.value = '9'
      await control.trigger('input')
      vi.advanceTimersByTime(40)
      slice(9)
      await nextTick()
      await control.trigger('change')
      await wrapper.get('[data-testid="mobile-slice-play"]').trigger('click')
      expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'single', deltaY: -8, exact: true })
      slice(1)
      await nextTick()
      expect(control.element.value).toBe('1')
      expect(control.attributes('aria-valuetext')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('restarts a numeric stack only once and waits for the first confirmed frame', async () => {
    vi.useFakeTimers()
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.activeTabKey.value = 'stack-tab'
    mockViewer.__setActiveTab(createStackTab('series-1', { imageSrc: 'slice:view-1:last', sliceLabel: '2 / 2' }))
    const info = { current: 1, total: 2 }
    const view = {
      frame: { header: { viewId: 'view-1', metadata: { slice_info: info } } },
      requestedIndex: 1, navigationGeneration: 0
    }
    const current = vi.spyOn(sliceRuntime, 'getSliceViewport').mockReturnValue(view as sliceRuntime.SliceViewport)
    const cancel = vi.spyOn(sliceRuntime, 'cancelStackStep').mockImplementation(() => {})
    mockViewer.handleViewportWheel.mockImplementation(({ deltaY }) => {
      view.requestedIndex += deltaY
      view.navigationGeneration++
    })
    const wrapper = mountShell()
    try {
      const play = wrapper.get('[data-testid="mobile-slice-play"]')
      await play.trigger('click')
      vi.advanceTimersByTime(850)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
      expect(view.requestedIndex).toBe(0)
      info.current = 0
      vi.advanceTimersByTime(850)
      expect(view.requestedIndex).toBe(1)
      info.current = 1
      vi.advanceTimersByTime(850)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(2)
      await nextTick()
      expect(play.classes()).not.toContain('mobile-shell__slice-play--active')
    } finally {
      wrapper.unmount()
      current.mockRestore()
      cancel.mockRestore()
    }
  })

  it('plays Stack slices with a front-end timer and stops when the tab changes', async () => {
    vi.useFakeTimers()
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.activeTabKey.value = 'stack-tab'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '1 / 24' }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-slice-play"]').trigger('click')

    vi.advanceTimersByTime(210)
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 1, exact: true })

    mockViewer.activeTabKey.value = 'next-tab'
    await flushPromises()
    mockViewer.handleViewportWheel.mockClear()
    vi.advanceTimersByTime(250)

    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
  })

  it('waits for each numeric frame and releases only the pending automatic step on pause', async () => {
    vi.useFakeTimers()
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.activeTabKey.value = 'stack-tab'
    mockViewer.__setActiveTab(createStackTab('series-1', { imageSrc: 'slice:view-1:first' }))
    const view = {
      frame: { header: { viewId: 'view-1', metadata: { slice_info: { current: 0, total: 24 } } } },
      requestedIndex: 0, navigationGeneration: 0
    }
    const current = vi.spyOn(sliceRuntime, 'getSliceViewport').mockReturnValue(view as sliceRuntime.SliceViewport)
    const cancel = vi.spyOn(sliceRuntime, 'cancelStackStep').mockImplementation(() => {})
    mockViewer.handleViewportWheel.mockImplementation(() => {
      view.requestedIndex++
      view.navigationGeneration++
    })
    const wrapper = mountShell()
    try {
      const play = wrapper.get('[data-testid="mobile-slice-play"]')
      await play.trigger('click')
      vi.advanceTimersByTime(900)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(1)
      view.frame.header.metadata.slice_info.current = 1
      vi.advanceTimersByTime(700)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(2)
      await play.trigger('click')
      expect(cancel).toHaveBeenCalledWith(view, 2)
      vi.advanceTimersByTime(700)
      expect(mockViewer.handleViewportWheel).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
      current.mockRestore()
      cancel.mockRestore()
    }
  })

  it('stops the running MPR plane on a pane switch and resumes only on explicit play', async () => {
    vi.useFakeTimers()
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.activeTabKey.value = 'mpr-tab'
    mockViewer.__setActiveTab(createMprTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-slice-play"]').trigger('click')
    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()

    vi.advanceTimersByTime(210)
    expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'mpr-ax', deltaY: 1, exact: true })

    mockViewer.handleViewportWheel.mockClear()
    await wrapper.get('[data-testid="mobile-mpr-plane-mpr-cor"]').trigger('click')
    vi.advanceTimersByTime(600)
    expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()

    const play = wrapper.get('[data-testid="mobile-slice-play"]')
    expect(play.classes()).not.toContain('mobile-shell__slice-play--active')
    await play.trigger('click')
    vi.advanceTimersByTime(210)
    expect(mockViewer.handleViewportWheel).toHaveBeenLastCalledWith({ viewportKey: 'mpr-cor', deltaY: 1, exact: true })
  })

  it('uses a discrete FPS slider in the mobile playback sheet', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '1 / 24' }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-playback"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-playback-fps"]').exists()).toBe(false)

    const slider = wrapper.get('[data-testid="mobile-playback-fps-slider"]')
    ;(slider.element as HTMLInputElement).value = '4'
    await slider.trigger('input')

    expect((slider.element as HTMLInputElement).value).toBe('4')
    expect(wrapper.get('[data-testid="mobile-playback-fps-control"]').text()).toContain('15 FPS')
  })

  it.each([
    ['missing image receipt', undefined],
    ['unverified version', 'v1'],
    ['other version', secondVersion],
    ['missing SOP', keyVersion]
  ] as const)('cannot mark a label alone with %s', async (_, version) => {
    mockViewer.seriesList.value = [createSeries({ instanceCount: 9, dataVersion: keyVersion })]
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))
    if (version) paintRemote(2, 9, version, version === keyVersion ? '' : '2.25.3')
    const wrapper = mountShell()
    try {
      const button = wrapper.get<HTMLButtonElement>('[data-testid="mobile-toggle-star"]')
      expect(button.element.disabled).toBe(true)
      await button.trigger('click')
      expect(window.localStorage.getItem(starKey('series-1'))).toBeNull()
    } finally { wrapper.unmount() }
  })

  it('keeps old bookmarks inaccessible and intact when the listed series changes in place', async () => {
    const old = JSON.stringify({ 'series-1': [{ sliceIndex: 6, label: 'PRIVATE OLD' }] })
    window.localStorage.setItem('dicomvision-key-slice-stars', old)
    seedStar()
    const row = createSeries({ instanceCount: 9, dataVersion: keyVersion })
    mockViewer.seriesList.value = [row]
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')
      expect(wrapper.get('[data-testid="mobile-favorites-legacy"]').text()).toContain('原片')
      expect(wrapper.text()).not.toContain('PRIVATE OLD')
      const oldButton = wrapper.get('[data-testid="mobile-open-favorite-slice"]')
      expect(wrapper.findAll('[data-testid="mobile-favorite-slice"]')).toHaveLength(1)
      mockViewer.seriesList.value = [{ ...row, dataVersion: secondVersion }]
      await oldButton.trigger('click')
      await flushPromises()
      expect(wrapper.findAll('[data-testid="mobile-favorite-slice"]')).toHaveLength(0)
      expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
      expect(mockViewer.handleViewportWheel).not.toHaveBeenCalled()
      expect(window.localStorage.getItem('dicomvision-key-slice-stars')).toBe(old)
      expect(JSON.parse(window.localStorage.getItem(starKey('series-1'))!)).toEqual([{ sliceIndex: 4 }])
      mockViewer.seriesList.value = [row]
      await nextTick()
      expect(wrapper.findAll('[data-testid="mobile-favorite-slice"]')).toHaveLength(1)
    } finally { wrapper.unmount() }
  })

  it.each(['single', 'fusion'] as const)('never retitles a %s history entry using a replacement with the same id', async kind => {
    const fusion = kind === 'fusion'
    const ct = createSeries({ seriesId: 'ct-series', modality: 'CT', studyInstanceUid: '1.2.3', dataVersion: keyVersion })
    const pet = createSeries({ seriesId: 'pet-series', modality: 'PT', studyInstanceUid: '1.2.3', dataVersion: keyVersion })
    mockViewer.seriesList.value = fusion ? [ct, pet] : [ct]
    mockViewer.selectedSeriesId.value = 'ct-series'
    mockViewer.__setActiveTab(createStackTab('ct-series'))
    if (fusion) mockViewer.openPetCtFusion.mockImplementationOnce(async () => mockViewer.__setActiveTab(createFusionTab()))
    const wrapper = mountShell()
    try {
      await wrapper.get('[data-testid="mobile-title-series-button"]').trigger('click')
      await wrapper.get(fusion ? '[data-testid="mobile-open-petct-fusion"]' : '[data-testid="mobile-open-stack"]').trigger('click')
      await flushPromises()
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-sheet-tab-history"]').trigger('click')
      const history = () => wrapper.get<HTMLButtonElement>('[data-testid="mobile-open-history-record"]')
      expect(history().element.disabled).toBe(false)
      const replacement = { ...(fusion ? pet : ct), seriesDescription: 'OTHER SCAN', dataVersion: secondVersion }
      mockViewer.seriesList.value = fusion ? [ct, replacement] : [replacement]
      await nextTick()
      expect(history().element.disabled).toBe(true)
      expect(history().text()).not.toContain('OTHER SCAN')
      await history().trigger('click')
      expect(fusion ? mockViewer.openPetCtFusion : mockViewer.openSeriesView).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })

  it.each(['cancel', 'navigate', 'wrong uid', 'conflict'] as const)('tracks the pending mobile bookmark through %s', async outcome => {
    mockViewer.seriesList.value = [createSeries({ dataVersion: keyVersion, instanceCount: 9 })]
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))
    paintRemote(2)
    const wrapper = mountShell()
    const star = () => wrapper.get('[data-testid="mobile-toggle-star"]')
    let finish!: () => void
    const held = new Promise<void>(resolve => { finish = resolve })
    postApiMock.mockImplementationOnce(async () => {
      await held
      if (outcome === 'conflict') throw new Error('Untrusted sample path')
      return { ...sliceIdentity('series-1', 2), ...(outcome === 'wrong uid' ? { sopInstanceUid: '2.25.9' } : {}) }
    })
    try {
      await star().trigger('click')
      await flushPromises()
      expect(postApiMock).toHaveBeenCalledOnce()
      expect(star().attributes('aria-busy')).toBe('true')
      expect(star().attributes('aria-pressed')).toBe('false')
      expect(star().attributes('aria-label')).toContain('取消')
      expect(window.localStorage.getItem(starKey('series-1'))).toBeNull()
      if (outcome === 'cancel') await star().trigger('click')
      if (outcome === 'navigate') mockViewer.handleViewportWheel({ viewportKey: 'single', deltaY: 3, exact: true })
      finish()
      await flushPromises()
      expect(star().attributes('aria-busy')).toBe('false')
      expect(star().attributes('aria-pressed')).toBe('false')
      const result = window.localStorage.getItem(starKey('series-1'))
      if (outcome === 'navigate') expect(JSON.parse(result!)).toEqual([{ sliceIndex: 2 }])
      else expect(result).toBeNull()
      if (outcome === 'wrong uid' || outcome === 'conflict') {
        expect(mockViewer.showStatusToast).toHaveBeenCalledWith(expect.stringContaining('未添加'), 'warning')
        expect(JSON.stringify(mockViewer.showStatusToast.mock.calls)).not.toContain('Untrusted sample path')
      } else expect(mockViewer.showStatusToast).not.toHaveBeenCalled()
    } finally { finish(); wrapper.unmount() }
  })

  it.each(['zh-CN', 'en-US'])('reports a temporary mark in the reader language on quota failure (%s)', async locale => {
    mockLocale.value = locale
    mockViewer.seriesList.value = [createSeries({ dataVersion: secondVersion, instanceCount: 9 })]
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))
    paintRemote(2, 9, secondVersion)
    const wrapper = mountShell()
    const failure = vi.spyOn(window.localStorage, 'setItem').mockImplementation((key) => {
      if (key.startsWith('dicomvision-key-slice-stars:')) throw new Error('private storage detail')
    })
    try {
      postApiMock.mockResolvedValueOnce({ ...sliceIdentity('series-1', 2), dataVersion: secondVersion })
      const star = wrapper.get('[data-testid="mobile-toggle-star"]')
      await star.trigger('click')
      await flushPromises()
      expect(mockViewer.showStatusToast).toHaveBeenCalledWith(
        expect.stringContaining(locale === 'zh-CN' ? '仅在当前页面' : 'temporary'), 'warning',
        expect.objectContaining({ durationMs: 6500 })
      )
      expect(JSON.stringify(mockViewer.showStatusToast.mock.calls)).not.toContain('private storage detail')
      expect(star.attributes('aria-pressed')).toBe('true')
      expect(window.localStorage.getItem(starKey('series-1', secondVersion))).toBeNull()
      failure.mockRestore()
      await star.trigger('click')
      expect(star.attributes('aria-pressed')).toBe('false')
    } finally { failure.mockRestore(); wrapper.unmount() }
  })

  it('stars the current Stack slice from the slice panel star control', async () => {
    mockViewer.seriesList.value = [createSeries({ instanceCount: 9, dataVersion: keyVersion })]
    paintRemote(2)
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '3 / 9' }))

    const wrapper = mountShell()
    postApiMock.mockResolvedValueOnce(sliceIdentity('series-1', 2))
    const star = wrapper.get('[data-testid="mobile-toggle-star"]')
    await star.trigger('click')
    await flushPromises()
    expect(JSON.parse(window.localStorage.getItem(starKey('series-1'))!)).toEqual([{ sliceIndex: 2 }])
    expect(star.attributes('aria-pressed')).toBe('true')
    await star.trigger('click')
    await flushPromises()
    expect(postApiMock).toHaveBeenCalledOnce()
    expect(window.localStorage.getItem(starKey('series-1'))).toBeNull()
    wrapper.unmount()
  })

  it('shows all favorite DICOM slices from the More sheet', async () => {
    seedStar()
    paintRemote(0)
    mockViewer.seriesList.value = [createSeries({ instanceCount: 9, dataVersion: keyVersion })]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab('series-1', { sliceLabel: '1 / 9' }))

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')

    expect(wrapper.get('[data-testid="mobile-favorites-summary"]').text()).toContain('1')
    expect(wrapper.findAll('[data-testid="mobile-favorite-slice"]')).toHaveLength(1)

    await wrapper.get('[data-testid="mobile-open-favorite-slice"]').trigger('click')
    await flushPromises()

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Stack', { useHangingProtocol: false })
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'single', deltaY: 4, exact: true })

    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-favorites"]').trigger('click')
    await wrapper.get('[data-testid="mobile-remove-favorite-slice"]').trigger('click')

    expect(wrapper.find('[data-testid="mobile-favorites-empty"]').exists()).toBe(true)
  })

  it('discards a lost fusion destination, including late slider events while disconnected', async () => {
    const tab = createFusionTab()
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    await wrapper.get('[data-testid="stub-fusion-pet"]').trigger('click')
    const slider = () => wrapper.get('[data-testid="mobile-slice-range"]')
    const old = slider()
    await old.setValue('10')
    vi.mocked(mockViewer.handleViewportWheel).mockClear()
    mockViewer.connectionState.value = 'disconnected'
    await flushPromises()
    expect(slider().attributes('disabled')).toBeDefined()
    expect((slider().element as HTMLInputElement).value).toBe('1')
    expect(wrapper.get('[data-testid="mobile-tool-fusion"]').attributes('disabled')).toBeDefined()
    mockViewer.connectionState.value = 'connected'
    await flushPromises()
    await old.trigger('change')
    await slider().setValue('2')
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledExactlyOnceWith({
      viewportKey: 'fusion-pet-ax', deltaY: 1, exact: true
    })
  })

  it('uses CT steps in the PET pane and distinguishes the requested slice from the displayed slice', async () => {
    const tab = createFusionTab()
    mockViewer.__setActiveTab(tab)
    const wrapper = mountShell()
    await wrapper.get('[data-testid="stub-fusion-pet"]').trigger('click')
    const slider = wrapper.get('[data-testid="mobile-slice-range"]')
    expect(slider.attributes('max')).toBe('10')
    expect(slider.attributes('aria-label')).toContain('CT')
    expect(wrapper.get('.mobile-shell__slice-copy span').text()).toContain('CT')
    await slider.setValue('7')
    expect(wrapper.get('.mobile-shell__slice-copy strong').text()).toBe('1 / 10')
    expect(slider.attributes('aria-valuetext')).toBe('Loading 7 / 10, showing 1')
    expect(mockViewer.handleViewportWheel).toHaveBeenCalledWith({ viewportKey: 'fusion-pet-ax', deltaY: 6, exact: true })
    mockViewer.__setActiveTab({ ...tab, fusionSliceLabels: { ...tab.fusionSliceLabels, 'fusion-ct-ax': '7 / 10', 'fusion-pet-ax': '14 / 20' } })
    await flushPromises()
    expect(wrapper.get('.mobile-shell__slice-copy strong').text()).toBe('7 / 10')
    expect(slider.attributes('aria-valuetext')).toBeUndefined()
    await slider.setValue('10')
    await slider.setValue('1')
    expect(mockViewer.handleViewportWheel.mock.calls.slice(-2)).toEqual([
      [{ viewportKey: 'fusion-pet-ax', deltaY: 9, exact: true }],
      [{ viewportKey: 'fusion-pet-ax', deltaY: -9, exact: true }]
    ])
  })

  for (const mode of ['compare', 'fusion'] as const) {
    it(`prevents stale Tag activation when the current ${mode} pane no longer has a view`, async () => {
      const compare = mode === 'compare'
      const tab = compare ? createCompareTab() : createFusionTab()
      const source = compare ? 'series-1' : 'ct-series'
      const target = compare ? 'series-2' : 'pet-series'
      mockViewer.seriesList.value = [createSeries({ seriesId: source }), createSeries({ seriesId: target })]
      mockViewer.selectedSeriesId.value = source
      mockViewer.__setActiveTab(tab)
      const wrapper = mountShell()
      await wrapper.get(compare ? '[data-testid="stub-compare-b"]' : '[data-testid="stub-fusion-pet"]').trigger('click')
      await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
      await wrapper.get('[data-testid="mobile-sheet-tab-tag"]').trigger('click')
      const action = wrapper.get('[data-testid="mobile-open-tag"]')
      expect(action.attributes('disabled')).toBeUndefined()
      mockViewer.__setActiveTab({ ...tab, compareViewIds: undefined, fusionViewIds: undefined })
      await flushPromises()
      expect(action.attributes('disabled')).toBeDefined()
      await action.trigger('click')
      expect(mockViewer.openSeriesView).not.toHaveBeenCalled()
      mockViewer.__setActiveTab(tab)
      await flushPromises()
      await action.trigger('click')
      expect(mockViewer.openSeriesView).toHaveBeenCalledWith(target, 'Tag', { useHangingProtocol: false })
    })
  }

  it('opens Tag as a read-only mobile view and pages tag instances', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createStackTab())

    const wrapper = mountShell()
    await wrapper.get('[data-testid="mobile-more-button"]').trigger('click')
    await wrapper.get('[data-testid="mobile-sheet-tab-tag"]').trigger('click')
    await wrapper.get('[data-testid="mobile-open-tag"]').trigger('click')

    expect(mockViewer.openSeriesView).toHaveBeenCalledWith('series-1', 'Tag', { useHangingProtocol: false })

    mockViewer.__setActiveTab(createTagTab())
    await flushPromises()
    const pager = wrapper.findAll('.mobile-shell__tag-pager button')
    expect(pager.map(button => button.attributes('aria-label'))).toEqual(['上一实例', '下一实例', '关闭标签'])
    expect(wrapper.get('.mobile-shell__tag-header').text()).toContain('序列内实例 1 / 2')
    await pager[1].trigger('click')

    expect(mockViewer.handleTagIndexChange).toHaveBeenCalledWith({ tabKey: 'tag-tab', index: 1 })

    await wrapper.get('[data-testid="mobile-close-tag"]').trigger('click')

    expect(mockViewer.closeTab).toHaveBeenCalledWith('tag-tab')
  })

  it.each(['zh-CN', 'en-US'])('shows why a legacy server only allows reading one confirmed instance (%s)', async locale => {
    mockLocale.value = locale
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.__setActiveTab(createTagTab('series-1', { tagSourceStatus: 'unverified', tagDataVersion: null }))
    const wrapper = mountShell()
    expect(wrapper.get('[data-testid="mobile-tag-source-notice"]').text()).toContain(
      locale === 'zh-CN' ? '未核实影像版本' : 'Source version unverified'
    )
    expect(wrapper.get('.mobile-shell__tag-list').text()).toContain('Demo')
    for (const button of wrapper.findAll('.mobile-shell__tag-pager button').slice(0, 2)) {
      expect(button.attributes('disabled')).toBeDefined()
    }
    expect(wrapper.get('[data-testid="mobile-close-tag"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="mobile-tag-search"]').setValue('modality')
    expect(wrapper.get('.mobile-shell__tag-list').text()).not.toContain('Demo')
    expect(wrapper.get('[data-testid="mobile-tag-source-notice"]').isVisible()).toBe(true)
    mockViewer.__setActiveTab(createTagTab())
    await nextTick()
    expect(wrapper.find('[data-testid="mobile-tag-source-notice"]').exists()).toBe(false)
    expect(wrapper.findAll('.mobile-shell__tag-pager button')[1].attributes('disabled')).toBeUndefined()
  })

  it.each(['changed', 'unsupported'] as const)('keeps old metadata out of a blocked tag view (%s)', async tagSourceStatus => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.__setActiveTab(createTagTab('series-1', { tagSourceStatus, tagLoadError: 'Check this source.' }))
    const wrapper = mountShell()
    expect(wrapper.get('[data-testid="mobile-tag-view"]').text()).toContain('Check this source.')
    expect(wrapper.find('.mobile-shell__tag-list').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mobile-tag-search"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mobile-close-tag"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.findAll('.mobile-shell__tag-pager button')[1].attributes('disabled')).toBeDefined()
  })

  it('filters mobile Tag rows by tag metadata and can clear the search', async () => {
    mockViewer.seriesList.value = [createSeries()]
    mockViewer.selectedSeriesId.value = 'series-1'
    mockViewer.__setActiveTab(createTagTab())

    const wrapper = mountShell()

    expect(wrapper.findAll('.mobile-shell__tag-row')).toHaveLength(2)

    await wrapper.get('[data-testid="mobile-tag-search"]').setValue('modality')

    expect(wrapper.findAll('.mobile-shell__tag-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('Modality')
    expect(wrapper.text()).not.toContain('PatientName')

    await wrapper.get('[data-testid="mobile-tag-search-clear"]').trigger('click')

    expect(wrapper.findAll('.mobile-shell__tag-row')).toHaveLength(2)
  })

  it('opens the lightweight mobile settings overlay from the header', async () => {
    const wrapper = mountShell()

    await wrapper.get('[data-testid="mobile-settings-button"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="mobile-settings-overlay"]').exists()).toBe(true)
  })

  it('requests orientation lock immediately from the mobile settings overlay', async () => {
    const lockMock = vi.fn().mockResolvedValue(undefined)
    const unlockMock = vi.fn()
    Object.defineProperty(window.screen, 'orientation', {
      configurable: true,
      value: {
        lock: lockMock,
        unlock: unlockMock
      }
    })
    const wrapper = mountShell()

    await wrapper.get('[data-testid="mobile-settings-button"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="mobile-settings-landscape-stub"]').trigger('click')

    expect(lockMock).toHaveBeenCalledWith('landscape-primary')
  })
})
