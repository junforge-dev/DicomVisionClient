// Generated from DicomVisionServer FastAPI OpenAPI schemas.
// Do not edit by hand. Regenerate with:
//   uv run python scripts/generate_openapi_types.py --output ../DicomVisionClient/src/shared/generated/backendApi.ts


export interface AnnotationOverlayPayload {
  annotationId: string
  toolType: string
  points: OverlayPointPayload[]
  text?: string
  color?: string
  size?: string
  scope?: 'image' | 'series'
  sliceIndex?: number | null
}

export interface Body_upload_dicom_files_api_v1_dicom_upload_post {
  files: string[]
  relativePaths?: string[] | null
  retainedSeriesIds?: string | null
  uploadViewGroups?: string | null
}

export interface CornerInfoPayload {
  topLeft?: string[]
  topRight?: string[]
  bottomLeft?: string[]
  bottomRight?: string[]
  tags?: Record<string, string[]>
}

export interface CornerInfoRequest {
  seriesId: string
}

export interface CornerInfoResponse {
  cornerInfo: CornerInfoPayload
}

export interface CprExportCheck {
  dataVersion: string
  pixelRisk: 'noDeclaredRisk' | 'unmarked' | 'declaredRisk'
}

export interface CprFrameRequest {
  viewId: string
  dataVersion: string
  requestId: string
  generation: number
}

export interface CprHistoricalReferenceRequest {
  viewId: string
  dataVersion: string
  requestId: string
  generation: number
  pose: CprPatientPlane
  pixelFingerprint: string
  frameOfReferenceUid: string
}

export interface CprPatientPlane {
  center: [number, number, number]
  row: [number, number, number]
  col: [number, number, number]
  normal: [number, number, number]
  width: number
  height: number
  spacingRow: number
  spacingCol: number
}

export interface CprReferenceRequest {
  viewId: string
  dataVersion: string
  requestId: string
  generation: number
  mprRevision: number
  offset: number
  anchorPatient?: [number, number, number] | null
}

export interface CprRequest {
  viewId: string
  dataVersion: string
  requestId: string
  generation: number
  pathId: string
  pathRevision: number
  points: [number, number, number][]
  stepMm?: number
  widthMm?: number
  angleRadians?: number
  projection?: 'thin' | 'mean' | 'mip'
  thicknessMm?: number
  sectionColumn?: number | null
}

export interface CprSourceRequest {
  viewId: string
  dataVersion: string
}

export interface CurvedSliceGeometry {
  width: number
  height: number
  pixelToPatient?: null
  patientToPixel?: null
  spacing?: [number, number] | null
  frameOfReferenceUid?: string | null
  kind?: 'curved'
  pathId: string
  pathRevision: number
  centers: [number, number, number][]
  laterals: [number, number, number][]
  distancesMm: number[]
  offsetsMm: number[]
}

export interface DicomCompatibilityIssue {
  code: string
  severity?: 'info' | 'warning' | 'error'
  title: string
  detail?: string | null
  affectedInstances?: number
}

export interface DicomCompatibilityRequest {
  seriesId: string
}

export interface DicomCompatibilityResponse {
  seriesId: string
  issues?: DicomCompatibilityIssue[]
}

export interface DicomDeidentifyRequest {
  seriesId: string
  expectedDataVersion?: string
  fieldKeys?: ('patientIdentity' | 'patientDemographics' | 'datesAndTimes' | 'accessionInstitution' | 'physiciansOperators' | 'descriptions' | 'deviceInfo' | 'privateTags' | 'uids')[]
  replacementPrefix?: string
}

export interface DicomTagItem {
  tag: string
  keyword: string
  name: string
  vr: string
  value: string
  depth?: number
  tagPath?: string[]
}

export interface DicomTagModifyJobStatusResponse {
  jobId: string
  dataVersion?: string
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  statusUrl: string
  artifactUrl?: string | null
  error?: string | null
  artifactKind?: 'dicom' | 'zip' | null
  fileName?: string | null
  mediaType?: string | null
  modifiedCount?: number | null
  processedCount?: number
  progressPercent?: number
  seriesFolder?: string | null
  totalCount?: number
  createdAt: string
  completedAt?: string | null
}

export interface DicomTagModifyRequest {
  seriesId: string
  expectedDataVersion?: string
  index?: number
  tagPath: string[]
  value: string
  scope?: 'current' | 'series'
}

export interface DicomTagsRequest {
  seriesId: string
  expectedDataVersion?: string
  index?: number
}

export interface DicomTagsResponse {
  seriesId: string
  dataVersion?: string
  index: number
  total: number
  instanceNumber?: number | null
  sopInstanceUid?: string | null
  filePath?: string | null
  items?: DicomTagItem[]
}

export interface EditTargetRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
}

export interface ExpectedFusionPetDisplay {
  petUnit: string
  petWindowMin: number
  petWindowMax: number
}

export interface ExpectedFusionRegistration {
  translateRowMm: number
  translateColMm: number
  rotationDegrees: number
}

export interface ExportMeasurementQuantity {
  name: string
  value: number
  unit: string
}

export interface FourDPhaseItem {
  phaseIndex: number
  label: string
  seriesId?: string | null
  stablePhaseKey?: string | null
  imageSrc?: string
  viewportImages?: Record<string, string>
  status?: 'pending' | 'ready' | 'error'
}

export interface FourDPhasesRequest {
  seriesId: string
  includePreviewImages?: boolean
  previewPhaseIndex?: number | null
}

export interface FourDPhasesResponse {
  seriesId: string
  isFourDSeries?: boolean
  fourDPhaseCount?: number
  fourDPhases?: FourDPhaseItem[]
  viewCapability?: SeriesViewCapability
}

export interface FourDPlaybackFpsRequest {
  tabKey: string
  fps: number
}

export interface FourDPlaybackPhaseEvent {
  tabKey: string
  phaseIndex: number
}

export interface FourDPlaybackStartRequest {
  tabKey: string
  sourceSeriesId?: string | null
  phaseIndex: number
  phaseCount: number
  fps: number
}

export interface FourDPlaybackStateEvent {
  tabKey: string
  isPlaying: boolean
  code?: 'phase-source-conflict' | null
  fps?: number | null
  phaseIndex?: number | null
}

export interface FourDPlaybackStopRequest {
  tabKey: string
}

export interface FrameIndicesRequest {
  seriesId: string
  sopInstanceUids: string[]
}

export interface FrameIndicesResponse {
  seriesId: string
  indices: number[]
}

export interface FusionCompositeInfo {
  mode?: string
  revision: number
  alpha: number
  registration: FusionRegistrationInfo
  width: number
  height: number
  layers: FusionCompositeLayerInfo[]
  primaryImageUnchanged?: boolean
}

export interface FusionCompositeLayerInfo {
  key: string
  role: string
  imageFormat?: string
}

export interface FusionInfo {
  supportsLocalRegistrationDisplay?: boolean
  supportsRegistrationGeometryCheck?: boolean
  supportsRegistrationDisplayCheck?: boolean
  supportsRegistrationCheck?: boolean
  supportsRegistrationSaveCheck?: boolean
  paneRole: string
  ctSeriesId: string
  petSeriesId: string
  petPseudocolorPreset: string
  ctPseudocolorPreset?: string
  petPanePseudocolorPreset?: string
  mipPseudocolorPreset?: string
  petUnit?: string
  petUnitLabel?: string
  petWindowMin?: number | null
  petWindowMax?: number | null
  fusionWindowTarget?: 'ct' | 'pet'
  frameOfReferenceMatched?: boolean
  alpha: number
  revision: number
  registration: FusionRegistrationInfo
}

export interface FusionProjectionInfo {
  paneRole: string
  referenceWorld: [number, number, number]
  referenceX: number
  referenceY: number
  normalizedToWorldOrigin: [number, number, number]
  normalizedToWorldX: [number, number, number]
  normalizedToWorldY: [number, number, number]
  worldToNormalizedX: [number, number, number, number]
  worldToNormalizedY: [number, number, number, number]
}

export interface FusionRegistrationArtifactExportRequest {
  expectedPetDisplay?: ExpectedFusionPetDisplay
  displayedPetSettings?: ExpectedFusionPetDisplay
  expectedRegistration?: ExpectedFusionRegistration
  viewId: string
  mode: 'newDicom' | 'br'
  seriesDescription?: string | null
}

export interface FusionRegistrationExportRequest {
  expectedPetDisplay?: ExpectedFusionPetDisplay
  displayedPetSettings?: ExpectedFusionPetDisplay
  expectedRegistration?: ExpectedFusionRegistration
  viewId: string
  mode: 'newDicom' | 'br'
  seriesDescription?: string | null
  outputDirectory: string
}

export interface FusionRegistrationExportResponse {
  mode: 'newDicom' | 'br'
  directoryPath: string
  filePath?: string | null
  fileCount: number
  seriesDescription: string
  petUnit: string
  petUnitLabel: string
}

export interface FusionRegistrationInfo {
  translateRowMm?: number
  translateColMm?: number
  rotationDegrees?: number
  saved?: boolean
}

export interface HTTPValidationError {
  detail?: ValidationError[]
}

export interface LoadFolderRequest {
  folderPath: string
}

export interface LoadFolderResponse {
  seriesId?: string | null
  seriesList?: SeriesSummary[]
  changedSeriesIds?: string[]
  removedSeriesIds?: string[]
  retiredMaskSeriesIds?: string[]
  registrationRevision?: string | null
  registrationRecovery?: RegistrationRecovery | null
}

export interface LoadSampleResponse {
  seriesId?: string | null
  seriesList?: SeriesSummary[]
  changedSeriesIds?: string[]
  removedSeriesIds?: string[]
  retiredMaskSeriesIds?: string[]
  registrationRevision?: string | null
  registrationRecovery?: RegistrationRecovery | null
  samplePath: string
}

export interface LocalAiApplyRequest {
  view_id: string
  expected_source_revision: string
  expected_collection_revision: number
  idempotency_key: string
}

export interface LocalAiApplyResponse {
  id: string
  source_key: SourceKeyResponse
  mask_ids: string[]
}

export interface LocalAiCapabilitiesResponse {
  config_generation: number
  engine_version: string | null
  devices: string[]
  organs: string[]
  model_ready: boolean
  reason: string | null
}

export interface LocalAiJobResponse {
  id: string
  workspace_id: string
  source_key: SourceKeyResponse
  state: 'queued' | 'preparing' | 'running' | 'validating' | 'ready' | 'applied' | 'cancelled' | 'failed' | 'discarded'
  stage: string
  error: string | null
  result_summary: LocalAiResultSummary | null
  expires_at: number | null
  cleanup_state: 'clear' | 'pending' | 'quarantined'
}

export interface LocalAiResultSummary {
  organs: string[]
  empty_organs: string[]
  renal_lesions?: RenalLesionSummary[] | null
}

export interface LocalAiStartRequest {
  view_id: string
  series_id: string
  phase_id?: string | null
  data_revision: string
  organs: string[]
  analysis_kind?: 'organs' | 'renal_cysts'
  device: 'auto' | 'cpu' | 'gpu' | 'mps'
  config_generation: number
  submission_id?: string | null
  submission_epoch?: string | null
}

export interface LocalAiTargetResponse {
  eligible: boolean
  reason: string | null
  source_key: SourceKeyResponse | null
  collection_revision: number | null
  submission_epoch?: string | null
  withdrawal_idle?: boolean | null
}

export interface LocalAiWithdrawalReceipt {
  submission_id: string
  job_id: string | null
  settled: boolean
}

export interface MaskArchiveExportRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
  selected_mask_id?: string | null
}

export interface MaskArchiveImportResponse {
  id: string
  source_key: SourceKeyResponse
  collection_revision: number
  mask_ids: string[]
  masks: MaskMetadata[]
  mask_epoch: number
  selected_mask_id: string | null
}

export interface MaskCommandResponse {
  id: string
  source_key: SourceKeyResponse
  collection_revision: number
  mask_ids: string[]
  masks: MaskMetadata[]
  mask_epoch: number
}

export interface MaskDescriptorResponse {
  source_key: SourceKeyResponse
  collection_revision: number
  masks: MaskMetadata[]
  can_undo?: boolean
  can_redo?: boolean
  mask_epoch: number
  confirmation_id: string
  frame_id: string
  sample_id: string
  geometry_revision: number
}

export interface MaskEditRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
  mask_id: string
  expected_mask_revision: number
}

export interface MaskLayerResponse {
  mask_id: string
  mask_revision: number
  dtype?: 'uint8'
  encoding?: 'base64'
  data_base64: string
}

export interface MaskListResponse {
  source_key: SourceKeyResponse
  collection_revision: number
  masks: MaskMetadata[]
}

export interface MaskMetadata {
  id: string
  organ_code: string
  label: string
  color: string
  visible: boolean
  revision: number
  provenance: Record<string, unknown>
}

export interface MaskPlaneReference {
  confirmationId: string
  sampleId: string
  frameId: string
  geometryRevision: number
  maskEpoch: number
}

export interface MaskSliceRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: string[] | null
}

export interface MaskSliceResponse {
  source_key: SourceKeyResponse
  source_fingerprint?: string | null
  stable_phase_key?: string | null
  frame_id: string
  sample_id: string
  confirmation_id: string
  geometry_revision: number
  collection_revision: number
  mask_epoch: number
  width: number
  height: number
  pixel_to_lps: number[][]
  thickness_mm: number
  layers: MaskLayerResponse[]
}

export interface MaskStatsResponse {
  mask_revision: number
  voxel_count: number
  volume_cm3: number
  valid_sample_count: number
  mean: number | null
  minimum: number | null
  maximum: number | null
  population_sd: number | null
}

export interface MaskStatsStatusResponse {
  requested_revision: number
  busy: boolean
  stats: MaskStatsResponse | null
  error: string | null
}

export interface MaskStyleRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
  mask_id: string
  expected_mask_revision: number
  label?: string
  color?: string
  visible?: boolean
}

export interface MeasurementOverlayPayload {
  pixelToViewport?: [number, number, number, number, number, number] | null
  outlinePoints?: OverlayPointPayload[] | null
  freeformMode?: 'polygon' | 'smooth' | null
  measurementId: string
  toolType: string
  points: OverlayPointPayload[]
  labelLines?: string[]
  scope?: 'image' | 'series'
  sliceIndex?: number | null
}

export interface MeasurementPointPayload {
  x: number
  y: number
}

export interface MontageDisplayConfigResponse {
  sourceVoiLut?: boolean
  seriesId: string
  modality: string
  windowInfo: WindowInfo
  petInfo?: PetInfo | null
}

export interface MprCrosshairInfo {
  centerX: number
  centerY: number
  hitRadius: number
  horizontalPosition?: number | null
  verticalPosition?: number | null
  horizontalAngleRad?: number | null
  verticalAngleRad?: number | null
  horizontalSlabOffsetX?: number | null
  horizontalSlabOffsetY?: number | null
  verticalSlabOffsetX?: number | null
  verticalSlabOffsetY?: number | null
}

export interface MprCursorInfo {
  centerWorld: [number, number, number]
  referenceCenterWorld: [number, number, number]
  orientationWorld: [[number, number, number], [number, number, number], [number, number, number]]
  linkedToVolumeRotation?: boolean
}

export interface MprFrameInfo {
  center: [number, number, number]
  axisSlice: [number, number, number]
  axisRow: [number, number, number]
  axisCol: [number, number, number]
}

export interface MprIntensityContext {
  modality?: string
  valueType?: string
  unit?: string
  label?: string
  quantitative?: boolean
  warnings?: string[]
}

export interface MprLocatorColor {
  id: string
  kind: 'box' | 'sphere'
  color: string
}

export interface MprLocatorRequest {
  viewId: string
  mprViewId: string
  frameId: string
  dataVersion: string
  volumeClipToken: string
  expectedMprRevision: number
  clientRevision: number
  palette?: MprLocatorColor[] | null
  opacity?: number | null
}

export interface MprLocatorResponse {
  viewId: string
  mprViewId: string
  frameId: string
  dataVersion: string
  volumeClipToken: string
  expectedMprRevision: number
  clientRevision: number
  palette?: MprLocatorColor[] | null
  opacity?: number | null
  png: string
}

export interface MprMipConfig {
  enabled?: boolean
  algorithm?: 'maximum' | 'minimum' | 'average' | 'sum'
  viewports?: Record<string, MprMipViewportConfig>
}

export interface MprMipViewportConfig {
  thickness?: number
}

export interface MprPlaneInfo {
  viewport: string
  centerWorld: [number, number, number]
  cursorCenterWorld: [number, number, number]
  rowWorld: [number, number, number]
  colWorld: [number, number, number]
  normalWorld: [number, number, number]
  pixelSpacingRowMm: number
  pixelSpacingColMm: number
  pixelSpacingNormalMm?: number
  outputShape: [number, number]
  row: [number, number, number]
  col: [number, number, number]
  normal: [number, number, number]
  imageToCanvasMatrix?: [[number, number, number], [number, number, number], [number, number, number]] | null
  isOblique: boolean
}

export interface MprSegmentationConfig {
  enabled?: boolean
  supportsDataVersionCheck?: boolean
  supportsUpperThreshold?: boolean
  clientRevision?: number
  selectedRegionId?: string | null
  selectedVoi?: boolean
  selectedVoiId?: string | null
  thresholdRegions?: MprThresholdRegion[]
  voiSpheres?: MprVoiSphere[]
  voiSphere?: MprVoiSphere | null
  lowerValue?: number | null
  upperValue?: number | null
  lowerHu?: number | null
  upperHu?: number | null
  intensityContext?: MprIntensityContext
  opacity?: number
  color?: string
  voiBox?: MprSegmentationVoiBox | null
}

export interface MprSegmentationOverlay {
  regions?: MprSegmentationOverlayRegion[]
}

export interface MprSegmentationOverlayPoint {
  x: number
  y: number
}

export interface MprSegmentationOverlayRect {
  xMin?: number
  yMin?: number
  xMax?: number
  yMax?: number
}

export interface MprSegmentationOverlayRegion {
  regionId: string
  visible?: boolean
  rect?: MprSegmentationOverlayRect | null
  displayBox?: MprThresholdRegionBox | null
  guidePoints?: MprSegmentationOverlayPoint[]
  guideWorldPoints?: MprSegmentationOverlayWorldPoint[]
  contourWorldPoints?: MprSegmentationOverlayWorldPoint[][]
  guideAuthoritative?: boolean
  guideIntersectsPlane?: boolean
  sampleRevision?: number
  samples?: MprSegmentationOverlaySamples | null
}

export interface MprSegmentationOverlaySamples {
  points?: number[]
  totalCount?: number
  sampledCount?: number
}

export interface MprSegmentationOverlayWorldPoint {
  x: number
  y: number
  z: number
}

export interface MprSegmentationVoiBox {
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  zMin?: number
  zMax?: number
}

export interface MprThresholdRegion {
  id: string
  enabled?: boolean
  label?: string
  thresholdValue?: number | null
  thresholdHu?: number | null
  upperThreshold?: number
  thresholdMode?: string
  thresholdPercentMax?: number | null
  thresholdPercentile?: number
  componentMode?: 'all' | 'hotspotConnected'
  color?: string
  box: MprThresholdRegionBox
  stats?: MprThresholdRegionStats | null
}

export interface MprThresholdRegionBox {
  centerWorld: [number, number, number]
  rowWorld: [number, number, number]
  colWorld: [number, number, number]
  normalWorld: [number, number, number]
  widthMm?: number
  heightMm?: number
  depthMm?: number
  sourceViewport?: string
}

export interface MprThresholdRegionStats {
  status?: 'ready' | 'empty' | 'error'
  message?: string | null
  valueMean?: number | null
  valueMin?: number | null
  valueMax?: number | null
  valueStdDev?: number | null
  huMean?: number | null
  huMin?: number | null
  huMax?: number | null
  huStdDev?: number | null
  volumeCm3?: number
  sampleCount?: number
  effectiveThresholdHu?: number | null
  effectiveThresholdValue?: number | null
  effectiveUpperThreshold?: number
  intensityContext?: MprIntensityContext
  uptakePeak?: number | null
  uptakePeakReason?: string | null
  mtvCm3?: number | null
  tlg?: number | null
  tlgAvailable?: boolean
  tlgReason?: string | null
}

export interface MprVoiSphere {
  id?: string | null
  label?: string
  enabled?: boolean
  centerWorld: [number, number, number]
  radiusMm?: number
  color?: string
  stats?: MprVoiSphereStats | null
}

export interface MprVoiSphereStats {
  valueMean?: number | null
  valueMin?: number | null
  valueMax?: number | null
  valueStdDev?: number | null
  huMean?: number | null
  huMin?: number | null
  huMax?: number | null
  huStdDev?: number | null
  volumeCm3?: number
  sampleCount?: number
  intensityContext?: MprIntensityContext
}

export interface MtfCurvePointPayload {
  frequency: number
  value: number
}

export interface MtfMetricsPayload {
  sensitivity?: MtfSensitivityRow[] | null
  fitQuality?: [number, number] | null
  sampling?: MtfSamplingPayload | null
  mtf50?: number | null
  mtf10?: number | null
  mtf50W?: number | null
  mtf10W?: number | null
  mtf50H?: number | null
  mtf10H?: number | null
  nyquistW?: number | null
  nyquistH?: number | null
  radialNyquist?: number | null
  fwhmW?: number | null
  fwhmH?: number | null
  peakValue?: number | null
  sampleCount?: number | null
  unit?: string | null
  sourceSizeCorrected?: boolean
}

export interface MtfPlane {
  sopInstanceUid: string
  sliceIndex: number
  width: number
  height: number
  spacingXyMm?: [number, number] | null
  matrix: [number, number, number, number, number, number]
  pixelOrigin?: 'edge' | null
}

export interface MtfQualityWarningPayload {
  code: string
  message: string
}

export interface MtfSamplingPayload {
  center: [number, number]
  integrationSize: [number, number]
  backgroundInnerSize: [number, number]
  backgroundOuterSize: [number, number]
  contextPixels: number
}

export interface MtfSensitivityAxis {
  mtf50?: number | null
  mtf10?: number | null
  error?: 'background' | 'spectrum' | null
}

export interface MtfSensitivityRow {
  variant: 'baseline110' | 'window90' | 'window100' | 'background55'
  w: MtfSensitivityAxis
  h: MtfSensitivityAxis
}

export interface MtfSourceRegion {
  sopInstanceUid: string
  pixelCorners: [[number, number], [number, number]]
}

export interface NoduleCandidate {
  edit_ref?: string | null
  score: number
  box_lps_mm: number[]
  center_lps_mm: number[]
  corners_lps_mm: number[][]
}

export interface NoduleDetectionReport {
  run_id: string
  source_key: SourceKeyResponse
  source_fingerprint: string
  model: 'lung_nodule_ct_detection'
  bundle_revision: string
  bundle_version: string
  config_sha256: string
  checkpoint_sha256: string
  coordinate_system: 'LPS'
  units: 'mm'
  score_threshold: number
  nms_threshold: number
  sliding_window_overlap: number
  device: 'cpu' | 'cuda'
  infer_patch_size_voxels: number[]
  sliding_window: boolean
  torch_version: string
  monai_version: string
  candidates: NoduleCandidate[]
}

export interface NoduleDetectionRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  source_key: SourceKeyResponse
  device?: 'auto' | 'cpu' | 'cuda'
}

export interface NoduleMaskRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
  edit_ref: string
  label: string
}

export interface NoduleMaskResponse {
  source_key: SourceKeyResponse
  mask_id: string
  collection_revision: number
}

export interface NoduleRuntimeResponse {
  model: 'lung_nodule_ct_detection'
  bundle_version: '0.6.10'
  torch_version: string
  monai_version: string
  devices: ('cpu' | 'cuda')[]
}

export interface NumericExportAnnotation {
  annotationId: string
  toolType: string
  text?: string
  color?: string
  size?: string
  pixelPoints: [number, number][]
}

export interface NumericExportDisplay {
  layers: Record<string, NumericExportLayerDisplay>
  transform: NumericExportTransform
}

export interface NumericExportLayerDisplay {
  windowFunction?: 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID' | 'LUT'
  width: number
  center: number
  scale: number
  offset: number
  preset: string
  invert: boolean
}

export interface NumericExportMeasurement {
  measurementId: string
  toolType: string
  layer: 'image' | 'ct' | 'pet'
  pixelPoints: [number, number][]
  labelLines: string[]
  quantities?: ExportMeasurementQuantity[]
}

export interface NumericExportTransform {
  zoom: number
  pan: [number, number]
  rotation: number
  flipX: boolean
  flipY: boolean
}

export interface NumericSliceContext {
  frameId: string
  dataVersion: string
  sliceIndex: number
  navigationGeneration: number
}

export interface NumericViewExportSnapshot {
  protocol?: 'slice-v1'
  frameId: string
  dataVersion: string
  sliceIndex?: number | null
  expectedMprRevision?: number | null
  width: number
  height: number
  imagePng?: string | null
  measurements?: NumericExportMeasurement[]
  annotations?: NumericExportAnnotation[]
  display?: NumericExportDisplay | null
  screenToPixel?: [number, number, number, number, number, number] | null
}

export interface OperationAcceptedResponse {
  success?: boolean
  message: string
  viewId: string
}

export interface OrientationInfo {
  top?: string | null
  right?: string | null
  bottom?: string | null
  left?: string | null
  volumeQuaternion?: [number, number, number, number] | null
}

export interface OverlayPointPayload {
  x: number
  y: number
}

export interface PacsDicomwebProfile {
  id: string
  name: string
  baseUrl: string
  qidoPath?: string
  wadoPath?: string
  authType?: 'none' | 'basic' | 'bearer'
  username?: string | null
  password?: string | null
  bearerToken?: string | null
  timeoutSeconds?: number
  preset?: 'orthanc' | 'dcm4chee' | 'custom'
}

export interface PacsDicomwebTestRequest {
  profile: PacsDicomwebProfile
}

export interface PacsDicomwebTestResponse {
  ok: boolean
  statusCode?: number | null
  message: string
}

export interface PacsDimseProfile {
  id: string
  name: string
  host: string
  port?: number
  calledAeTitle?: string
  clientAeTitle?: string
  queryModel?: 'study-root' | 'patient-root'
  timeoutSeconds?: number
}

export interface PacsDimseSeriesDownloadJobStatusResponse {
  seriesId?: string | null
  seriesList?: SeriesSummary[]
  changedSeriesIds?: string[]
  removedSeriesIds?: string[]
  retiredMaskSeriesIds?: string[]
  registrationRevision?: string | null
  registrationRecovery?: RegistrationRecovery | null
  studyInstanceUid?: string | null
  seriesInstanceUid?: string | null
  jobId: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  statusUrl: string
  error?: string | null
  folderPath?: string | null
  processedCount?: number
  progressPercent?: number
  totalCount?: number
  createdAt: string
  completedAt?: string | null
}

export interface PacsDimseSeriesDownloadRequest {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  studyInstanceUid: string
  seriesInstanceUid: string
  expectedInstanceCount?: number | null
  profile: PacsDimseProfile
}

export interface PacsDimseSeriesQueryRequest {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  profile: PacsDimseProfile
  studyInstanceUid: string
  seriesInstanceUid?: string | null
  modality?: string | null
  seriesDescription?: string | null
  bodyPartExamined?: string | null
  limit?: number
  offset?: number
}

export interface PacsDimseStudyQueryRequest {
  profile: PacsDimseProfile
  studyInstanceUid?: string | null
  patientId?: string | null
  patientName?: string | null
  accessionNumber?: string | null
  studyDescription?: string | null
  studyDateFrom?: string | null
  studyDateTo?: string | null
  modality?: string | null
  limit?: number
  offset?: number
}

export interface PacsDimseTestRequest {
  profile: PacsDimseProfile
}

export interface PacsQidoSeriesQueryRequest {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  profile: PacsDicomwebProfile
  studyInstanceUid: string
  seriesInstanceUid?: string | null
  modality?: string | null
  seriesDescription?: string | null
  bodyPartExamined?: string | null
  limit?: number
  offset?: number
}

export interface PacsQidoSeriesQueryResponse {
  items?: PacsSeriesItem[]
}

export interface PacsQidoStudyQueryRequest {
  profile: PacsDicomwebProfile
  studyInstanceUid?: string | null
  patientId?: string | null
  patientName?: string | null
  accessionNumber?: string | null
  studyDescription?: string | null
  studyDateFrom?: string | null
  studyDateTo?: string | null
  modality?: string | null
  limit?: number
  offset?: number
}

export interface PacsQidoStudyQueryResponse {
  items?: PacsStudyItem[]
}

export interface PacsSeriesItem {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  studyInstanceUid: string
  seriesInstanceUid: string
  seriesNumber?: string | null
  modality?: string | null
  seriesDescription?: string | null
  bodyPartExamined?: string | null
  numberOfSeriesRelatedInstances?: number | null
  raw?: Record<string, unknown>
}

export interface PacsSeriesPreviewRequest {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  studyInstanceUid: string
  seriesInstanceUid: string
  expectedInstanceCount?: number | null
  profile: PacsDicomwebProfile
  thumbnail?: boolean
}

export interface PacsSeriesPreviewResponse {
  studyInstanceUid: string
  seriesInstanceUid: string
  instanceCount?: number
  rows?: number | null
  columns?: number | null
  numberOfFrames?: number | null
  hasMultiFrameInstances?: boolean
  transferSyntaxes?: string[]
  isCompressed?: boolean
  photometricInterpretations?: string[]
  sopInstanceUid?: string | null
  thumbnailSrc?: string | null
  thumbnailError?: string | null
}

export interface PacsStudyItem {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  studyInstanceUid: string
  studyDate?: string | null
  studyTime?: string | null
  accessionNumber?: string | null
  studyDescription?: string | null
  modalitiesInStudy?: string[]
  numberOfStudyRelatedSeries?: number | null
  numberOfStudyRelatedInstances?: number | null
  raw?: Record<string, unknown>
}

export interface PacsWadoSeriesDownloadJobStatusResponse {
  seriesId?: string | null
  seriesList?: SeriesSummary[]
  changedSeriesIds?: string[]
  removedSeriesIds?: string[]
  retiredMaskSeriesIds?: string[]
  registrationRevision?: string | null
  registrationRecovery?: RegistrationRecovery | null
  studyInstanceUid?: string | null
  seriesInstanceUid?: string | null
  jobId: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  statusUrl: string
  error?: string | null
  folderPath?: string | null
  processedCount?: number
  progressPercent?: number
  totalCount?: number
  createdAt: string
  completedAt?: string | null
}

export interface PacsWadoSeriesDownloadRequest {
  patientId?: string | null
  patientName?: string | null
  patientIdIssuer?: string | null
  patientIdScope?: Record<string, string[]> | null
  studyInstanceUid: string
  seriesInstanceUid: string
  expectedInstanceCount?: number | null
  profile: PacsDicomwebProfile
}

export interface PetInfo {
  seriesId: string
  supportsPetWindowCheck?: boolean | null
  sourceUnit?: string
  sourceUnitLabel?: string
  petUnit?: string
  petUnitLabel?: string
  unitOptions?: PetUnitAvailability[]
  quantitative?: boolean
  quantificationStatus?: 'valid' | 'degraded' | 'unsupported' | 'quantitative' | 'source-only' | 'warning'
  dicomUnits?: string | null
  dicomSuvType?: string | null
  mappingProvenance?: string | null
  supportStatus?: 'static-supported' | 'unsupported'
  supportReason?: string | null
  photometricInterpretation?: string | null
  warnings?: string[]
  petWindowMin?: number | null
  petWindowMax?: number | null
  autoWindowMin?: number | null
  autoWindowMax?: number | null
  controlWindowMax?: number | null
  rangeIsAutoSuggestion?: boolean
  pseudocolorPreset?: string
  lutId?: string | null
  lutVersion?: string | null
  lutHash?: string | null
  petPanePseudocolorPreset?: string | null
  fusionOverlayPseudocolorPreset?: string | null
  tracerName?: string | null
  isFdg?: boolean
}

export interface PetSamplingBounds {
  pixelToVoxel: [[number, number, number], [number, number, number], [number, number, number]]
  shape: [number, number, number]
}

export interface PetUnitAvailability {
  unit: string
  label: string
  available: boolean
  reason?: string | null
  provenance?: string | null
  scale?: number | null
  offset?: number | null
  autoWindowMin?: number | null
  autoWindowMax?: number | null
  controlWindowMax?: number | null
}

export interface PlanarSliceGeometry {
  width: number
  height: number
  pixelToPatient: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]]
  patientToPixel: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]]
  spacing: [number, number]
  frameOfReferenceUid?: string | null
  kind?: 'planar'
}

export interface PngGuideLabel {
  x: number
  y: number
  color: string
  text: string
  fontSize: number
}

export interface PngGuidePoint {
  x: number
  y: number
  color: string
}

export interface PngGuideRect {
  x: number
  y: number
  color: string
  width: number
  height: number
}

export interface PngGuideScale {
  label: PngGuideLabel
  marks: PngGuideRect[]
}

export interface PngGuides {
  frameToken?: string | null
  directions?: PngGuideLabel[]
  scale?: PngGuideScale | null
}

export interface QaAirMetricsPayload {
  mean: number
  stdDev: number
  diameterMm: number
  sampleCount: number
  unit?: string
}

export interface QaAirPlacementPayload {
  center: [number, number]
  diameterMm: number
}

export interface QaNamedAirMetricsPayload {
  mean: number
  stdDev: number
  diameterMm: number
  sampleCount: number
  unit?: string
  id: string
}

export interface QaNamedAirPlacementPayload {
  center: [number, number]
  diameterMm: number
  id: string
}

export interface QaStackSliceIdentity {
  seriesId: string
  index: number
  sopInstanceUid: string
}

export interface QaWaterAccuracyMetricsPayload {
  centerMean: number
  deviationHu: number
  targetHu?: number
  unit?: string
}

export interface QaWaterCirclePlacementPayload {
  center: [number, number]
  diameterMm: number
  id: 'center' | 'left' | 'right' | 'top' | 'bottom' | 'noise'
}

export interface QaWaterGeometryPayload {
  waterDiameterMm?: number | null
  noiseDiameterMm?: number | null
  edgeClearanceMm?: number
}

export interface QaWaterMetricsPayload {
  air?: QaAirMetricsPayload | null
  airRois?: QaNamedAirMetricsPayload[] | null
  accuracy?: QaWaterAccuracyMetricsPayload | null
  uniformity?: QaWaterUniformityMetricsPayload | null
  noise?: QaWaterNoiseMetricsPayload | null
}

export interface QaWaterNoiseMetricsPayload {
  stdDev: number
  sampleCount: number
  diameterMm: number
  noisePercent: number
  unit?: string
}

export interface QaWaterRoiPayload {
  id: string
  label: string
  kind: 'water' | 'air' | 'noise'
  center: OverlayPointPayload
  radius: number
  sourceCenter: [number, number]
  sourceRadii: [number, number]
  axisX?: [number, number] | null
  axisY?: [number, number] | null
}

export interface QaWaterRoiStatsPayload {
  id: string
  label: string
  kind: 'water' | 'air' | 'noise'
  area: number
  width: number
  height: number
  mean: number
  stdDev: number
  sampleCount: number
  deviationFromCenter?: number | null
  sizeUnit: string
  areaUnit: string
  unit?: string
}

export interface QaWaterSamplePayload {
  sourceFingerprint?: string | null
  index: number
  sourceSize?: [number, number] | null
  spacingXY: [number, number]
  phantomDiameterMm: number | null
  sourceSlice?: QaStackSliceIdentity | null
  normalizedToPixel?: [number, number, number, number, number, number] | null
  calculatedAt: string
}

export interface QaWaterUniformityMetricsPayload {
  centerMean: number
  maxDeviation: number
  consistencyRange?: number | null
  horizontalDifference?: number | null
  verticalDifference?: number | null
  peripheralMeans: number[]
  roiStats?: QaWaterRoiStatsPayload[]
  unit?: string
}

export interface RadiomicsFeature {
  group: 'shape' | 'firstorder' | 'glcm'
  name: string
  unit: string
  value: number
}

export interface RadiomicsReport {
  source_key: SourceKeyResponse
  source_fingerprint: string
  mask_id: string
  mask_revision: number
  voxel_count: number
  mask_offset_zyx: [number, number, number]
  mask_shape_zyx: [number, number, number]
  mask_sha256: string
  ijk_to_lps: number[][]
  run_id: string
  preset: 'CT-native-25HU-v1'
  versions: Record<string, string>
  features: RadiomicsFeature[]
}

export interface RadiomicsRuntimeResponse {
  preset: 'CT-native-25HU-v1'
  versions: Record<string, string>
}

export interface RampReferenceRequest {
  viewId: string
  sourceSlice: QaStackSliceIdentity
  fingerprint: string
  window?: RampReferenceWindow | null
  preset?: string
}

export interface RampReferenceResponse {
  sourceSlice: QaStackSliceIdentity
  fingerprint: string | null
  legacyFingerprint?: string | null
  width: number
  height: number
  spacingXyMm: [number, number]
  png: string
}

export interface RampReferenceWindow {
  ww: number
  wl: number
}

export interface RampRequest {
  viewId: string
  sourceSlice: QaStackSliceIdentity
  pixelCorners: [[number, number], [number, number]]
  direction: 'x' | 'y'
  method?: 'half_height' | 'gaussian'
  angleDegrees: number
}

export interface RampResponse {
  direction: 'x' | 'y'
  method: 'half_height' | 'gaussian'
  spacingMm: number
  angleDegrees: number
  background: number
  profile: number[]
  fittedProfile: number[] | null
  fwhmMm: number | null
  thicknessMm: number | null
  warnings: ('low-signal' | 'truncated' | 'multiple-lobes' | 'missing-crossing' | 'poor-fit' | 'negative-lobe')[]
  sourceSlice: QaStackSliceIdentity
  pixelBounds: [number, number, number, number]
  sampleCount: number
  requestedMethod: 'half_height' | 'gaussian'
  sourceFingerprint: string | null
  algorithmVersion: string
  computedAt: string
}

export interface RampSourceRequest {
  viewId: string
  index: number
}

export interface RampSourceResponse {
  sourceSlice: QaStackSliceIdentity
  fingerprint: string | null
  legacyFingerprint?: string | null
  width: number
  height: number
  spacingXyMm: [number, number]
}

export interface RegistrationRecovery {
  activeSeriesIds: string[]
  seriesList: SeriesSummary[]
}

export interface RenalLesionSummary {
  mask_id: string
  side: 'left' | 'right'
  number: number
  center_lps_mm: [number, number, number]
  volume_ml: number
  voxel_count: number
}

export interface ScaleBarInfo {
  lengthNorm: number
  label: string
}

export interface SegDescription {
  number: number
  label: string
  color: string
  voxelCount: number
}

export interface SegDocument {
  revision: string
  instanceCount: number
  sourceSeriesId: string
  sourceDescription: string
  rows: number
  columns: number
  slices: number
  rowSpacing: number
  columnSpacing: number
  initialSlice: number
  segments: SegDescription[]
}

export interface SegEdit {
  segmentNumber: number
  sliceIndex: number
  row: number
  start: number
  end: number
  value: boolean
}

export interface SegExport {
  instanceIndex?: number
  revision: string
  edits: SegEdit[]
}

export interface SegRuns {
  number: number
  runs: [number, number, number][]
}

export interface SegSlice {
  imagePngBase64: string
  segments: SegRuns[]
}

export interface SeriesSummary {
  seriesId: string
  dataVersion?: string
  seriesInstanceUid?: string | null
  studyInstanceUid?: string | null
  patientId?: string | null
  patientGroupId?: string | null
  patientName?: string | null
  studyDate?: string | null
  studyDescription?: string | null
  accessionNumber?: string | null
  modality?: string | null
  seriesDescription?: string | null
  instanceCount: number
  width?: number | null
  height?: number | null
  thumbnailSrc?: string
  thumbnailUrl?: string
  folderPath: string
  isImageSeries?: boolean
  standardObjectType?: string | null
  preferredViewType?: string | null
  isFourDSeries?: boolean
  fourDPhaseCount?: number | null
  fourDPhases?: FourDPhaseItem[] | null
  compatibilityIssues?: DicomCompatibilityIssue[]
  viewCapabilities?: Record<string, SeriesViewCapability>
}

export interface SeriesViewCapability {
  supported?: boolean
  blockedCode?: string | null
  blockedReason?: string | null
}

export interface SliceFrameHeader {
  protocol?: 'slice-v1'
  viewId: string
  requestId?: string
  generation?: number
  frameId: string
  dataVersion: string
  byteOrder?: 'little'
  geometry: PlanarSliceGeometry | CurvedSliceGeometry | UnreferencedSliceGeometry
  layers: SliceLayer[]
  metadata: Record<string, unknown>
}

export interface SliceGeometry {
  width: number
  height: number
  pixelToPatient?: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]] | null
  patientToPixel?: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]] | null
  spacing?: [number, number] | null
  frameOfReferenceUid?: string | null
}

export interface SliceIdentityRequest {
  seriesId: string
  expectedDataVersion: string
  index: number
}

export interface SliceIdentityResponse {
  seriesId: string
  dataVersion: string
  index: number
  total: number
  sopInstanceUid: string
}

export interface SliceInfo {
  current: number
  total: number
}

export interface SliceLayer {
  key: 'image' | 'ct' | 'pet'
  dtype: 'float32' | 'uint8'
  channels: 1 | 3
  byteOffset: number
  byteLength: number
  unit?: string | null
  monochrome1?: boolean
}

export interface SliceRequest {
  protocol?: 'slice-v1'
  viewId: string
  requestId?: string
  generation?: number
  sliceIndex?: number | null
  expectedMprRevision?: number | null
}

export interface SourceIdentitiesRequest {
  seriesIds: string[]
}

export interface SourceIdentitiesResponse {
  sources: SourceIdentity[]
}

export interface SourceIdentity {
  seriesId: string
  fingerprint: string
  instanceCount: number
}

export interface SourceKeyResponse {
  workspace_id: string
  series_id: string
  phase_id: string | null
  data_revision: string
}

export interface StrokeRequest {
  view_id: string
  confirmation_id: string
  frame_id: string
  expected_geometry_revision: number
  expected_source_revision: string
  expected_collection_revision: number
  mask_ids?: null
  source_key: SourceKeyResponse
  idempotency_key: string
  mask_id: string
  expected_mask_revision: number
  operation: 'paint' | 'erase'
  brush_shape?: 'slice' | 'sphere'
  diameter_mm: number
  points_lps: number[][]
}

export interface SurfaceRenderConfig {
  preset?: string
  isoValue?: number
  smoothing?: number
  decimation?: number
  color?: string
  ambient?: number
  diffuse?: number
  specular?: number
  roughness?: number
}

export interface UnreferencedSliceGeometry {
  width: number
  height: number
  pixelToPatient?: null
  patientToPixel?: null
  spacing?: [number, number] | null
  frameOfReferenceUid?: string | null
  kind?: 'unreferenced'
  sourceFrameId: string
}

export interface ValidationError {
  loc: (string | number)[]
  msg: string
  type: string
  input?: unknown
  ctx?: Record<string, unknown>
}

export interface ViewCloseRequest {
  viewId: string
}

export interface ViewColorInfo {
  pseudocolorPreset: string
}

export interface ViewCreateRequest {
  seriesId: string
  viewType: 'Stack' | 'MPR' | '3D' | 'PET' | 'AX' | 'COR' | 'SAG' | 'FusionCTAxial' | 'FusionPETAxial' | 'FusionOverlayAxial' | 'FusionPETCoronalMip'
  secondarySeriesId?: string | null
  expectedDataVersion?: string
  expectedSecondaryDataVersion?: string
  fusionPaneRole?: string | null
  viewGroupKey?: string | null
  fourDPhaseIndex?: number | null
  fourDSourceSeriesId?: string | null
  expectedStablePhaseKey?: string | null
}

export interface ViewCreateResponse {
  viewId: string
}

export interface ViewExportAnnotationOverlayPayload {
  annotationId: string
  toolType: string
  points: ViewExportPointPayload[]
  text?: string
  color?: string
  size?: string
  graphicPoints?: [number, number][] | null
}

export interface ViewExportMeasurementOverlayPayload {
  measurementId: string
  toolType: string
  points: ViewExportPointPayload[]
  labelLines?: string[]
  graphicPoints?: [number, number][] | null
  patientPoints?: [number, number, number][] | null
  frameOfReferenceUid?: string | null
  quantities?: ExportMeasurementQuantity[] | null
}

export interface ViewExportOverlaysPayload {
  annotations?: ViewExportAnnotationOverlayPayload[]
  measurements?: ViewExportMeasurementOverlayPayload[]
  cornerInfo?: CornerInfoPayload | null
  cornerInfoFrameToken?: string | null
}

export interface ViewExportPointPayload {
  x: number
  y: number
}

export interface ViewExportRequest {
  pngGuides?: PngGuides | null
  pngLongEdge?: number | null
  exportFrameToken?: string
  expectedFrameId?: string
  viewId: string
  exportFormat: 'png' | 'dicom' | 'dicom-sr' | 'dicom-gsps'
  clientSnapshot?: NumericViewExportSnapshot | null
  overlays?: ViewExportOverlaysPayload
  overlayMode?: string | null
  preserveSourceDicom?: boolean
}

export interface ViewHoverRequest {
  viewId: string
  x: number
  y: number
  frameId?: string | null
  dataVersion?: string | null
}

export interface ViewHoverResponse {
  viewId: string
  row: number
  col: number
  pixelValue?: number | null
  valueLabel?: string | null
  valueUnit?: string | null
  displayText?: string | null
  frameId?: string | null
  dataVersion?: string | null
  mprRevision?: number | null
  fusionRevision?: number | null
  stale?: boolean
}

export interface ViewImageResponse {
  volumeClipToken?: string
  canvasSize?: ViewSize
  supportsSourceGeometryExport?: boolean
  supportsFrameCheck?: boolean
  exportFrameToken?: string | null
  mtfPlane?: MtfPlane | null
  slice_info: SliceInfo
  window_info: WindowInfo
  imageFormat: 'png' | 'jpeg' | 'webp'
  viewId: string
  frameId?: string | null
  dataVersion?: string | null
  supportsWindowCheck?: boolean
  windowUnit?: 'HU'
  windowDomain?: string
  sourceDataVersions?: Record<string, string>
  mpr_crosshair?: MprCrosshairInfo | null
  mprCursor?: MprCursorInfo | null
  mprFrame?: MprFrameInfo | null
  mprRevision?: number | null
  maskPlane?: MaskPlaneReference | null
  maskPlaneUnavailable?: string | null
  mprPlane?: MprPlaneInfo | null
  scaleBar?: ScaleBarInfo | null
  cornerInfo?: CornerInfoPayload | null
  measurements?: MeasurementOverlayPayload[]
  annotations?: AnnotationOverlayPayload[]
  orientation?: OrientationInfo | null
  transform?: ViewTransformPayload | null
  color?: ViewColorInfo | null
  petInfo?: PetInfo | null
  fusionInfo?: FusionInfo | null
  petSamplingBounds?: PetSamplingBounds | null
  fusionComposite?: FusionCompositeInfo | null
  fusionProjection?: FusionProjectionInfo | null
  mprMipConfig?: MprMipConfig | null
  mprSegmentationConfig?: MprSegmentationConfig | null
  mprSegmentationOverlay?: MprSegmentationOverlay | null
  mprCrosshairMode?: 'orthogonal' | 'double-oblique'
  volumePreset?: string | null
  volumeValueUnit?: 'HU'
  volumeConfig?: VolumeRenderConfig | null
  render3dMode?: 'volume' | 'surface' | null
  surfaceConfig?: SurfaceRenderConfig | null
  volumeRenderOptions?: VolumeRenderOptions | null
}

export interface ViewMtfAnalyzeRequest {
  expectedFrameId?: string
  checkStability?: boolean
  analysisMethod?: 'legacy' | 'direct_fft' | 'tukey_fft' | 'gaussian'
  sourceRegion?: MtfSourceRegion | null
  viewId: string
  viewportKey: string
  points: MeasurementPointPayload[]
  sourceSliceIndex?: number | null
}

export interface ViewMtfAnalyzeResponse {
  frameId?: string
  analysisMethod?: 'legacy' | 'direct_fft' | 'tukey_fft' | 'gaussian'
  actualMethod?: 'legacy' | 'direct_fft' | 'tukey_fft' | 'gaussian' | null
  viewId: string
  viewportKey: string
  points: MeasurementPointPayload[]
  metrics: MtfMetricsPayload
  curve: MtfCurvePointPayload[]
  curveW?: MtfCurvePointPayload[]
  curveH?: MtfCurvePointPayload[]
  qualityWarnings?: MtfQualityWarningPayload[]
  isPlaceholder?: boolean
}

export interface ViewOperationRequest {
  volumeClipToken?: string
  expectedRegistration?: ExpectedFusionRegistration
  expectedWindowDomain?: string
  expectedPetUnit?: string
  expectedDataVersion?: string
  expectedSegmentationDataVersion?: string
  expectedFrameId?: string
  freeformMode?: 'polygon' | 'smooth' | null
  viewId: string
  opType: 'scroll' | 'crosshair' | 'pan' | 'zoom' | 'window' | 'pseudocolor' | 'transform2d' | 'rotate3d' | 'reset' | 'volumePreset' | 'volumeConfig' | 'render3dMode' | 'surfaceConfig' | 'volumeRenderOptions' | 'volumeClip' | 'mprMipConfig' | 'mprSegmentation' | 'mprOblique' | 'mprCrosshairMode' | 'mprStateSync' | 'measurement' | 'annotation' | 'fusionRegistration' | 'fusionConfig' | 'petConfig'
  imageFormat?: 'png' | 'jpeg' | 'webp'
  coordinateSpace?: 'canvas' | 'patient-lps'
  expectedMprRevision?: number | null
  expectedMprSamplingRevision?: number | null
  confirmationId?: string | null
  patientPoint?: [number, number, number] | null
  patientAnchor?: [number, number, number] | null
  patientPivot?: [number, number, number] | null
  expectedFusionRevision?: number | null
  numericSliceContext?: NumericSliceContext | null
  measurementId?: string | null
  annotationId?: string | null
  viewportKey?: string | null
  subOpType?: string | null
  actionType?: 'start' | 'move' | 'end' | 'delete' | null
  x?: number | null
  y?: number | null
  canvasX?: number | null
  canvasY?: number | null
  canvasWidth?: number | null
  canvasHeight?: number | null
  interactionId?: string | null
  anchorX?: number | null
  anchorY?: number | null
  currentX?: number | null
  currentY?: number | null
  pivotX?: number | null
  pivotY?: number | null
  rotationDeltaDegrees?: number | null
  line?: 'horizontal' | 'vertical' | null
  points?: MeasurementPointPayload[] | null
  zoom?: number | null
  delta?: number | null
  ww?: number | null
  wl?: number | null
  pseudocolorPreset?: string | null
  fusionPseudocolorTargets?: ('fusion-ct-ax' | 'fusion-pet-ax' | 'fusion-overlay-ax' | 'fusion-pet-cor-mip')[] | null
  fusionAlpha?: number | null
  fusionManualRegistration?: boolean | null
  fusionPetUnit?: string | null
  fusionPetPanePseudocolorPreset?: string | null
  fusionWindowTarget?: 'ct' | 'pet' | null
  fusionPetWindowMin?: number | null
  fusionPetWindowMax?: number | null
  fusionPetControlWindowMax?: number | null
  petUnit?: string | null
  petWindowMin?: number | null
  petWindowMax?: number | null
  petControlWindowMax?: number | null
  fusionRegistrationFile?: Record<string, unknown> | null
  mprMipConfig?: MprMipConfig | null
  mprSegmentationConfig?: MprSegmentationConfig | null
  mprCrosshairMode?: 'orthogonal' | 'double-oblique' | null
  toolType?: string | null
  text?: string | null
  color?: string | null
  size?: string | null
  scope?: 'image' | 'series' | null
  sliceIndex?: number | null
  sourceViewId?: string | null
  rotationDegrees?: number | null
  hor_flip?: boolean | null
  ver_flip?: boolean | null
  volumeConfig?: VolumeRenderConfig | null
  render3dMode?: 'volume' | 'surface' | null
  surfaceConfig?: SurfaceRenderConfig | null
  volumeRenderOptions?: VolumeRenderOptionsInput | null
  removeBed?: boolean | null
}

export interface ViewQaWaterAnalyzeRequest {
  waterPlacements?: QaWaterCirclePlacementPayload[] | null
  waterGeometry?: QaWaterGeometryPayload | null
  airPlacements?: QaNamedAirPlacementPayload[] | null
  airPlacement?: QaAirPlacementPayload | null
  sourceSlice?: QaStackSliceIdentity | null
  viewId: string
  viewportKey: string
  metrics?: string[]
}

export interface ViewQaWaterAnalyzeResponse {
  sample?: QaWaterSamplePayload | null
  viewId: string
  viewportKey: string
  rois: QaWaterRoiPayload[]
  metrics?: QaWaterMetricsPayload
  status?: 'ready' | 'error'
  message?: string | null
}

export interface ViewSetSizeRequest {
  preserveRelativeZoom?: boolean
  opType: 'setSize'
  size: ViewSize
  viewId: string
  imageFormat?: 'png' | 'jpeg' | 'webp'
}

export interface ViewSize {
  width: number
  height: number
}

export interface ViewSizeAcceptedResponse {
  success?: boolean
  message: string
  viewId: string
  supportsConditionalBind?: boolean
}

export interface ViewTransformPayload {
  rotationDegrees?: number
  horFlip?: boolean
  verFlip?: boolean
  zoom?: number
  fitZoom?: number | null
  offsetX?: number
  offsetY?: number
}

export interface VolumeClipPointPayload {
  x: number
  y: number
}

export interface VolumeClipState {
  mode: 'inside' | 'outside'
  points?: VolumeClipPointPayload[]
}

export interface VolumeHeader {
  protocol?: 'volume-v1'
  seriesId: string
  dataVersion: string
  byteOrder?: 'little'
  dtype: 'float32' | 'int16'
  shapeKji: [number, number, number]
  fullShapeKji: [number, number, number]
  lodStrideKji: [number, number, number]
  kjiToPatient: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]]
  patientToKji: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]]
  frameOfReferenceUid?: string | null
  unit?: string | null
  rescaleSlope?: number
  rescaleIntercept?: number
  monochrome1?: boolean
  byteLength: number
  quantitativeFullResRequired: boolean
}

export interface VolumeLayerConfig {
  key: string
  label: string
  enabled?: boolean
  ww: number
  wl: number
  opacity: number
  colorStart: string
  colorEnd: string
}

export interface VolumeLightingConfig {
  shading?: boolean
  interpolation?: 'nearest' | 'linear' | 'cubic'
  ambient?: number
  diffuse?: number
  specular?: number
  roughness?: number
}

export interface VolumeRenderConfig {
  preset: string
  blendMode: 'composite' | 'mip'
  layers: VolumeLayerConfig[]
  lighting?: VolumeLightingConfig
}

export interface VolumeRenderOptions {
  removeBed?: boolean
  clip?: VolumeClipState | null
  supportsRemoveBed?: boolean
}

export interface VolumeRenderOptionsInput {
  removeBed?: boolean
  clip?: VolumeClipState | null
}

export interface VolumeRequest {
  protocol?: 'volume-v1'
  seriesId: string
  maxBytes?: number
  preferredDtype?: 'float32' | 'int16'
}

export interface WindowInfo {
  ww?: number | null
  wl?: number | null
}

export interface ApiOperations {
  CapabilitiesApiV1AiCapabilitiesGet: { method: 'GET'; path: '/api/v1/ai/capabilities'; request: never; response: LocalAiCapabilitiesResponse }
  StartJobApiV1AiJobsPost: { method: 'POST'; path: '/api/v1/ai/jobs'; request: LocalAiStartRequest; response: LocalAiJobResponse }
  GetJobApiV1AiJobsJobIdGet: { method: 'GET'; path: '/api/v1/ai/jobs/{job_id}'; request: never; response: LocalAiJobResponse }
  ApplyJobApiV1AiJobsJobIdApplyPost: { method: 'POST'; path: '/api/v1/ai/jobs/{job_id}/apply'; request: LocalAiApplyRequest; response: LocalAiApplyResponse }
  CancelJobApiV1AiJobsJobIdCancelPost: { method: 'POST'; path: '/api/v1/ai/jobs/{job_id}/cancel'; request: never; response: LocalAiJobResponse }
  DiscardJobApiV1AiJobsJobIdDiscardPost: { method: 'POST'; path: '/api/v1/ai/jobs/{job_id}/discard'; request: never; response: LocalAiJobResponse }
  ProbeNodulesApiV1AiNodulesProbePost: { method: 'POST'; path: '/api/v1/ai/nodules/probe'; request: never; response: NoduleRuntimeResponse }
  ProbeApiV1AiProbePost: { method: 'POST'; path: '/api/v1/ai/probe'; request: never; response: LocalAiCapabilitiesResponse }
  ProbeRadiomicsApiV1AiRadiomicsProbePost: { method: 'POST'; path: '/api/v1/ai/radiomics/probe'; request: never; response: RadiomicsRuntimeResponse }
  WithdrawSubmissionApiV1AiSubmissionsWithdrawPost: { method: 'POST'; path: '/api/v1/ai/submissions/withdraw'; request: LocalAiStartRequest; response: boolean | LocalAiWithdrawalReceipt }
  TargetApiV1AiTargetsViewIdGet: { method: 'GET'; path: '/api/v1/ai/targets/{view_id}'; request: never; response: LocalAiTargetResponse }
  CheckDicomCompatibilityApiV1DicomCompatibilityPost: { method: 'POST'; path: '/api/v1/dicom/compatibility'; request: DicomCompatibilityRequest; response: DicomCompatibilityResponse }
  GetCornerInfoApiV1DicomCornerInfoPost: { method: 'POST'; path: '/api/v1/dicom/cornerInfo'; request: CornerInfoRequest; response: CornerInfoResponse }
  DeidentifyDicomSeriesApiV1DicomDeidentifyPost: { method: 'POST'; path: '/api/v1/dicom/deidentify'; request: DicomDeidentifyRequest; response: unknown }
  CreateDeidentifyDicomSeriesJobApiV1DicomDeidentifyJobsPost: { method: 'POST'; path: '/api/v1/dicom/deidentify/jobs'; request: DicomDeidentifyRequest; response: DicomTagModifyJobStatusResponse }
  GetDeidentifyDicomSeriesJobApiV1DicomDeidentifyJobsJobIdGet: { method: 'GET'; path: '/api/v1/dicom/deidentify/jobs/{job_id}'; request: never; response: DicomTagModifyJobStatusResponse }
  GetDeidentifyDicomSeriesJobArtifactApiV1DicomDeidentifyJobsJobIdArtifactGet: { method: 'GET'; path: '/api/v1/dicom/deidentify/jobs/{job_id}/artifact'; request: never; response: unknown }
  GetFourDPhasesApiV1DicomFourDPhasesPost: { method: 'POST'; path: '/api/v1/dicom/fourD/phases'; request: FourDPhasesRequest; response: FourDPhasesResponse }
  GetFourDPreviewApiV1DicomFourDPreviewGet: { method: 'GET'; path: '/api/v1/dicom/fourD/preview'; request: never; response: unknown }
  LoadFolderApiV1DicomLoadFolderPost: { method: 'POST'; path: '/api/v1/dicom/loadFolder'; request: LoadFolderRequest; response: LoadFolderResponse }
  LoadSampleFolderApiV1DicomLoadSamplePost: { method: 'POST'; path: '/api/v1/dicom/loadSample'; request: never; response: LoadSampleResponse }
  ModifyDicomTagApiV1DicomModifyTagPost: { method: 'POST'; path: '/api/v1/dicom/modifyTag'; request: DicomTagModifyRequest; response: unknown }
  CreateModifyDicomTagJobApiV1DicomModifyTagJobsPost: { method: 'POST'; path: '/api/v1/dicom/modifyTag/jobs'; request: DicomTagModifyRequest; response: DicomTagModifyJobStatusResponse }
  GetModifyDicomTagJobApiV1DicomModifyTagJobsJobIdGet: { method: 'GET'; path: '/api/v1/dicom/modifyTag/jobs/{job_id}'; request: never; response: DicomTagModifyJobStatusResponse }
  GetModifyDicomTagJobArtifactApiV1DicomModifyTagJobsJobIdArtifactGet: { method: 'GET'; path: '/api/v1/dicom/modifyTag/jobs/{job_id}/artifact'; request: never; response: unknown }
  GetMontageCornerInfoApiV1DicomMontageCornerInfoGet: { method: 'GET'; path: '/api/v1/dicom/montage/corner-info'; request: never; response: CornerInfoResponse }
  GetMontageDisplayConfigApiV1DicomMontageDisplayConfigGet: { method: 'GET'; path: '/api/v1/dicom/montage/display-config'; request: never; response: MontageDisplayConfigResponse }
  GetMontageTileApiV1DicomMontageTileGet: { method: 'GET'; path: '/api/v1/dicom/montage/tile'; request: never; response: unknown }
  ExportSegApiV1DicomSegSeriesIdExportPost: { method: 'POST'; path: '/api/v1/dicom/seg/{seriesId}/export'; request: SegExport; response: Uint8Array }
  OpenSegApiV1DicomSegSeriesIdOpenGet: { method: 'GET'; path: '/api/v1/dicom/seg/{seriesId}/open'; request: never; response: SegDocument }
  SliceSegApiV1DicomSegSeriesIdSliceGet: { method: 'GET'; path: '/api/v1/dicom/seg/{seriesId}/slice'; request: never; response: SegSlice }
  GetSliceIdentityApiV1DicomSliceIdentityPost: { method: 'POST'; path: '/api/v1/dicom/slice-identity'; request: SliceIdentityRequest; response: SliceIdentityResponse }
  GetDicomTagsApiV1DicomTagsPost: { method: 'POST'; path: '/api/v1/dicom/tags'; request: DicomTagsRequest; response: DicomTagsResponse }
  GetSeriesThumbnailApiV1DicomThumbnailGet: { method: 'GET'; path: '/api/v1/dicom/thumbnail'; request: never; response: unknown }
  UploadDicomFilesApiV1DicomUploadPost: { method: 'POST'; path: '/api/v1/dicom/upload'; request: never; response: LoadFolderResponse }
  CreateDicomwebSeriesDownloadJobApiV1PacsDicomwebDownloadSeriesJobsPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/downloadSeries/jobs'; request: PacsWadoSeriesDownloadRequest; response: PacsWadoSeriesDownloadJobStatusResponse }
  GetDicomwebSeriesDownloadJobApiV1PacsDicomwebDownloadSeriesJobsJobIdGet: { method: 'GET'; path: '/api/v1/pacs/dicomweb/downloadSeries/jobs/{job_id}'; request: never; response: PacsWadoSeriesDownloadJobStatusResponse }
  CancelDicomwebSeriesDownloadJobApiV1PacsDicomwebDownloadSeriesJobsJobIdCancelPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/downloadSeries/jobs/{job_id}/cancel'; request: never; response: PacsWadoSeriesDownloadJobStatusResponse }
  QueryDicomwebSeriesApiV1PacsDicomwebSeriesPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/series'; request: PacsQidoSeriesQueryRequest; response: PacsQidoSeriesQueryResponse }
  PreviewDicomwebSeriesApiV1PacsDicomwebSeriesPreviewPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/seriesPreview'; request: PacsSeriesPreviewRequest; response: PacsSeriesPreviewResponse }
  QueryDicomwebStudiesApiV1PacsDicomwebStudiesPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/studies'; request: PacsQidoStudyQueryRequest; response: PacsQidoStudyQueryResponse }
  TestDicomwebConnectionApiV1PacsDicomwebTestPost: { method: 'POST'; path: '/api/v1/pacs/dicomweb/test'; request: PacsDicomwebTestRequest; response: PacsDicomwebTestResponse }
  CreateDimseSeriesDownloadJobApiV1PacsDimseDownloadSeriesJobsPost: { method: 'POST'; path: '/api/v1/pacs/dimse/downloadSeries/jobs'; request: PacsDimseSeriesDownloadRequest; response: PacsDimseSeriesDownloadJobStatusResponse }
  GetDimseSeriesDownloadJobApiV1PacsDimseDownloadSeriesJobsJobIdGet: { method: 'GET'; path: '/api/v1/pacs/dimse/downloadSeries/jobs/{job_id}'; request: never; response: PacsDimseSeriesDownloadJobStatusResponse }
  CancelDimseSeriesDownloadJobApiV1PacsDimseDownloadSeriesJobsJobIdCancelPost: { method: 'POST'; path: '/api/v1/pacs/dimse/downloadSeries/jobs/{job_id}/cancel'; request: never; response: PacsDimseSeriesDownloadJobStatusResponse }
  QueryDimseSeriesApiV1PacsDimseSeriesPost: { method: 'POST'; path: '/api/v1/pacs/dimse/series'; request: PacsDimseSeriesQueryRequest; response: PacsQidoSeriesQueryResponse }
  QueryDimseStudiesApiV1PacsDimseStudiesPost: { method: 'POST'; path: '/api/v1/pacs/dimse/studies'; request: PacsDimseStudyQueryRequest; response: PacsQidoStudyQueryResponse }
  TestDimseConnectionApiV1PacsDimseTestPost: { method: 'POST'; path: '/api/v1/pacs/dimse/test'; request: PacsDimseTestRequest; response: PacsDicomwebTestResponse }
  ArchiveExportApiV1SegmentationArchiveExportPost: { method: 'POST'; path: '/api/v1/segmentation/archive/export'; request: MaskArchiveExportRequest; response: Uint8Array }
  ArchiveImportApiV1SegmentationArchiveImportPost: { method: 'POST'; path: '/api/v1/segmentation/archive/import'; request: Blob; response: MaskArchiveImportResponse }
  DeleteApiV1SegmentationDeletePost: { method: 'POST'; path: '/api/v1/segmentation/delete'; request: MaskEditRequest; response: MaskCommandResponse }
  DescriptorApiV1SegmentationDescriptorViewIdGet: { method: 'GET'; path: '/api/v1/segmentation/descriptor/{view_id}'; request: never; response: MaskDescriptorResponse }
  ListMasksApiV1SegmentationMasksViewIdGet: { method: 'GET'; path: '/api/v1/segmentation/masks/{view_id}'; request: never; response: MaskListResponse }
  NodulesApiV1SegmentationNodulesPost: { method: 'POST'; path: '/api/v1/segmentation/nodules'; request: NoduleDetectionRequest; response: NoduleDetectionReport }
  CandidateMaskApiV1SegmentationNodulesMaskPost: { method: 'POST'; path: '/api/v1/segmentation/nodules/mask'; request: NoduleMaskRequest; response: NoduleMaskResponse }
  RadiomicsApiV1SegmentationRadiomicsPost: { method: 'POST'; path: '/api/v1/segmentation/radiomics'; request: MaskEditRequest; response: RadiomicsReport }
  RedoApiV1SegmentationRedoPost: { method: 'POST'; path: '/api/v1/segmentation/redo'; request: EditTargetRequest; response: MaskCommandResponse }
  SampleApiV1SegmentationSlicePost: { method: 'POST'; path: '/api/v1/segmentation/slice'; request: MaskSliceRequest; response: MaskSliceResponse }
  StatisticsApiV1SegmentationStatisticsPost: { method: 'POST'; path: '/api/v1/segmentation/statistics'; request: MaskEditRequest; response: MaskStatsStatusResponse }
  StrokeApiV1SegmentationStrokePost: { method: 'POST'; path: '/api/v1/segmentation/stroke'; request: StrokeRequest; response: MaskCommandResponse }
  StyleApiV1SegmentationStylePost: { method: 'POST'; path: '/api/v1/segmentation/style'; request: MaskStyleRequest; response: MaskCommandResponse }
  UndoApiV1SegmentationUndoPost: { method: 'POST'; path: '/api/v1/segmentation/undo'; request: EditTargetRequest; response: MaskCommandResponse }
  CloseViewApiV1ViewClosePost: { method: 'POST'; path: '/api/v1/view/close'; request: ViewCloseRequest; response: OperationAcceptedResponse }
  GetCprApiV1ViewCprPost: { method: 'POST'; path: '/api/v1/view/cpr'; request: CprRequest; response: unknown }
  CheckCprExportApiV1ViewCprExportCheckPost: { method: 'POST'; path: '/api/v1/view/cpr/export-check'; request: CprSourceRequest; response: CprExportCheck }
  GetCprReferenceApiV1ViewCprReferencePost: { method: 'POST'; path: '/api/v1/view/cpr/reference'; request: CprReferenceRequest; response: unknown }
  GetHistoricalReferenceApiV1ViewCprReferenceHistoryPost: { method: 'POST'; path: '/api/v1/view/cpr/reference/history'; request: CprHistoricalReferenceRequest; response: unknown }
  GetCprSourceApiV1ViewCprSourcePost: { method: 'POST'; path: '/api/v1/view/cpr/source'; request: CprSourceRequest; response: Record<string, unknown> }
  CreateViewApiV1ViewCreatePost: { method: 'POST'; path: '/api/v1/view/create'; request: ViewCreateRequest; response: ViewCreateResponse }
  ExportViewApiV1ViewExportPost: { method: 'POST'; path: '/api/v1/view/export'; request: ViewExportRequest; response: unknown }
  ExportFusionRegistrationApiV1ViewFusionRegistrationExportPost: { method: 'POST'; path: '/api/v1/view/fusion/registration/export'; request: FusionRegistrationExportRequest; response: FusionRegistrationExportResponse }
  ExportFusionRegistrationArtifactApiV1ViewFusionRegistrationExportArtifactPost: { method: 'POST'; path: '/api/v1/view/fusion/registration/export/artifact'; request: FusionRegistrationArtifactExportRequest; response: unknown }
  ProjectMprLocatorApiV1ViewMprLocatorPost: { method: 'POST'; path: '/api/v1/view/mpr/locator'; request: MprLocatorRequest; response: MprLocatorResponse }
  AnalyzeMtfApiV1ViewMtfAnalyzePost: { method: 'POST'; path: '/api/v1/view/mtf/analyze'; request: ViewMtfAnalyzeRequest; response: ViewMtfAnalyzeResponse }
  AnalyzeQaRampApiV1ViewQaRampAnalyzePost: { method: 'POST'; path: '/api/v1/view/qa/ramp/analyze'; request: RampRequest; response: RampResponse }
  RenderQaRampReferenceApiV1ViewQaRampReferencePost: { method: 'POST'; path: '/api/v1/view/qa/ramp/reference'; request: RampReferenceRequest; response: RampReferenceResponse }
  IdentifyQaRampApiV1ViewQaRampSourcePost: { method: 'POST'; path: '/api/v1/view/qa/ramp/source'; request: RampSourceRequest; response: RampSourceResponse }
  AnalyzeQaWaterApiV1ViewQaWaterAnalyzePost: { method: 'POST'; path: '/api/v1/view/qa/water/analyze'; request: ViewQaWaterAnalyzeRequest; response: ViewQaWaterAnalyzeResponse }
  SetViewSizeApiV1ViewSetSizePost: { method: 'POST'; path: '/api/v1/view/setSize'; request: ViewSetSizeRequest; response: ViewSizeAcceptedResponse }
  GetNumericSliceApiV1ViewSlicePost: { method: 'POST'; path: '/api/v1/view/slice'; request: SliceRequest; response: unknown }
  GetNumericVolumeApiV1ViewVolumePost: { method: 'POST'; path: '/api/v1/view/volume'; request: VolumeRequest; response: unknown }
  FrameIndicesApiV1WorkspaceFrameIndicesPost: { method: 'POST'; path: '/api/v1/workspace/frame-indices'; request: FrameIndicesRequest; response: FrameIndicesResponse }
  ReleaseWorkspaceApiV1WorkspaceReleasePost: { method: 'POST'; path: '/api/v1/workspace/release'; request: never; response: Record<string, unknown> }
  SourceIdentitiesApiV1WorkspaceSourceIdentitiesPost: { method: 'POST'; path: '/api/v1/workspace/source-identities'; request: SourceIdentitiesRequest; response: SourceIdentitiesResponse }
  GetWorkspaceStatsApiV1WorkspaceStatsGet: { method: 'GET'; path: '/api/v1/workspace/stats'; request: never; response: Record<string, unknown> }
  HealthcheckHealthGet: { method: 'GET'; path: '/health'; request: never; response: Record<string, string> }
}
