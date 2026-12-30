import { io, type Socket } from 'socket.io-client'
import type { ExpectedFusionRegistration } from '@shared/generated/backendApi'
import type { DragActionType, ViewOperationType } from '@shared/viewerConstants'
import { getWorkspaceId, usesSessionWorkspace } from './workspaceIdentity'
import type { SliceHeader, SliceRequest } from '../rendering/slice/protocol'
import { imagingModeController } from '../rendering/modes/imagingMode'
import { getDrawingFrameIdentity, isVolumeDataVersion } from '../rendering/presentedExportFrame'
import { applyLocalSliceOperation, clientSlicesEnabled, getSliceViewport, isClientSlicesEnabled, prepareSliceOperation } from '../rendering/slice/runtime'
import { onLocalMeasurementDraft, offLocalMeasurementDraft } from '../rendering/slice/measurements'
import type {
  FourDPlaybackFpsRequest,
  FourDPlaybackPhaseEvent,
  FourDPlaybackStartRequest,
  FourDPlaybackStateEvent,
  FourDPlaybackStopRequest,
  MeasurementDraftPayload,
  MeasurementDraftPoint,
  MprCrosshairMode,
  MprViewportKey,
  MprMipOperationConfig,
  MprSegmentationOperationConfig,
  ViewProgressInfo,
  ViewHoverPayload,
  ViewHoverResponse,
  ViewerImageTransportFormat,
  ViewImageResponse,
  Render3DMode,
  SurfaceRenderConfig,
  VolumeRenderOptions,
  VolumeRenderConfig
} from '../types/viewer'

type ViewActionType = DragActionType | 'delete'
type SocketAckCallback = (error: Error | null, response?: SocketAckPayload) => void
/** Wait for the same downlink, returning false if the transport or mode changed. */
export type FirstFrameSync = (timeoutMs: number) => Promise<boolean>
const BIND_VIEW_ACK_TIMEOUT_MS = 3000
export const FIRST_STACK_TRANSFER_LIMIT_MS = 60_000
const VIEW_OPERATION_ACK_TIMEOUT_MS = 8000

// python-socketio may deliver the binary payload either as two arguments or as a
// single tuple-like message depending on transport/adapter behavior.
export type ImageUpdateExtraBinaries = Record<string, ArrayBuffer | Uint8Array | number[]>

type ImageUpdateSocketArgs =
  | [payload: Partial<ViewImageResponse>, imageBinary: ArrayBuffer | Uint8Array]
  | [payload: Partial<ViewImageResponse>, imageBinary: ArrayBuffer | Uint8Array, extraBinaries: ImageUpdateExtraBinaries]
  | [message: [Partial<ViewImageResponse>, ArrayBuffer | Uint8Array]]
  | [message: [Partial<ViewImageResponse>, ArrayBuffer | Uint8Array, ImageUpdateExtraBinaries]]

interface SocketAckPayload {
  volumeClipToken?: string
  registrationChecked?: boolean
  ok?: boolean
  code?: string
  frameId?: string
  sharedInitialResize?: boolean
  mprRevision?: number
}

interface SocketErrorPayload {
  code?: string
  workspaceGeneration?: string
  message?: string
  viewId?: string
  interactionId?: string | null
  mprRevision?: number | null
  mprBatchId?: string | null
  mprBatchViewportKeys?: MprViewportKey[] | null
  mprBatchFinal?: boolean | null
}

export interface WebRtcIceServerConfig {
  urls: string | string[]
  username?: string
  credential?: string
}

export interface WebRtc3DConfigResponse {
  ok?: boolean
  message?: string
  transport?: 'webp' | 'webrtc'
  iceServers?: WebRtcIceServerConfig[]
  videoCodecs?: string[]
  videoCodec?: string
  videoBitrateBps?: number
  videoFps?: number
}

export interface WebRtc3DAnswerResponse {
  ok?: boolean
  message?: string
  viewId?: string
  sdp?: string
  type?: RTCSdpType
}

interface ViewBoundPayload {
  viewId: string
  bindingId?: number
}

type FirstFrameSyncPayload = Record<string, never> | { viewId: string; firstFrameAttemptId: number }

interface BindViewPayload extends ViewBoundPayload {
  firstFrameAttemptId?: number
  render?: boolean
  renderIfUnbound?: boolean
  shareInitialResize?: boolean
  imageFormat?: ViewerImageTransportFormat
  sliceProtocol?: 'slice-v1'
}

export interface ViewOperationPayload {
  volumeClipToken?: string
  expectedFrameId?: string
  expectedWindowDomain?: string
  expectedPetUnit?: string
  expectedDataVersion?: string
  expectedSegmentationDataVersion?: string
  /** Initial palette/config can be the first operation that subscribes this socket. */
  sliceProtocol?: 'slice-v1'
  freeformMode?: 'smooth' | 'polygon'
  viewId: string
  opType: ViewOperationType
  imageFormat?: ViewerImageTransportFormat
  coordinateSpace?: 'canvas' | 'patient-lps'
  expectedMprRevision?: number
  expectedMprSamplingRevision?: number
  patientPoint?: [number, number, number]
  confirmationId?: string
  patientAnchor?: [number, number, number]
  patientPivot?: [number, number, number]
  expectedFusionRevision?: number
  numericSliceContext?: { frameId: string; dataVersion: string; sliceIndex: number; navigationGeneration: number }
  measurementId?: string
  annotationId?: string
  subOpType?: string
  actionType?: ViewActionType
  x?: number
  y?: number
  canvasX?: number
  canvasY?: number
  canvasWidth?: number
  canvasHeight?: number
  interactionId?: string
  anchorX?: number
  anchorY?: number
  currentX?: number
  currentY?: number
  pivotX?: number
  pivotY?: number
  rotationDeltaDegrees?: number
  line?: 'horizontal' | 'vertical'
  points?: MeasurementDraftPoint[]
  viewportKey?: string
  toolType?: string
  text?: string
  color?: string
  size?: string
  scope?: 'image' | 'series'
  sliceIndex?: number | null
  zoom?: number
  delta?: number
  rotationDegrees?: number
  ww?: number
  wl?: number
  pseudocolorPreset?: string
  fusionPseudocolorTargets?: Array<'fusion-ct-ax' | 'fusion-pet-ax' | 'fusion-overlay-ax' | 'fusion-pet-cor-mip'>
  mprMipConfig?: MprMipOperationConfig
  mprSegmentationConfig?: MprSegmentationOperationConfig
  mprCrosshairMode?: MprCrosshairMode
  fusionAlpha?: number
  fusionManualRegistration?: boolean
  fusionPetUnit?: string
  fusionPetWindowMin?: number
  fusionPetWindowMax?: number
  fusionPetControlWindowMax?: number
  petUnit?: string
  petWindowMin?: number
  petWindowMax?: number
  petControlWindowMax?: number
  fusionPetPanePseudocolorPreset?: string
  fusionWindowTarget?: 'ct' | 'pet'
  fusionRegistrationFile?: Record<string, unknown>
  expectedRegistration?: ExpectedFusionRegistration
  sourceViewId?: string
  hor_flip?: boolean
  ver_flip?: boolean
  volumeConfig?: VolumeRenderConfig
  render3dMode?: Render3DMode
  surfaceConfig?: SurfaceRenderConfig
  volumeRenderOptions?: VolumeRenderOptions
  removeBed?: boolean
  previewFeedbackMode?: 'matched' | 'cadence'
}

export type ViewOperationInput = Omit<ViewOperationPayload, 'viewId'>

export interface ServerToClientEvents {
  connected: (payload: { sid: string; workspaceId?: string; workspaceGeneration?: string; capabilities?: string[] }) => void
  slice_result: (header: SliceHeader, binary: ArrayBuffer | Uint8Array) => void
  slice_error: (payload?: SocketErrorPayload) => void
  image_update: (...args: ImageUpdateSocketArgs) => void
  image_update_metadata: (payload: Partial<ViewImageResponse>) => void
  mpr_state_update: (payload: Partial<ViewImageResponse>) => void
  image_error: (payload?: SocketErrorPayload) => void
  render_error: (payload?: SocketErrorPayload) => void
  view_progress: (payload?: ViewProgressInfo) => void
  hover_info: (payload?: ViewHoverResponse) => void
  view_ack: (payload: { success?: boolean; message?: string; viewId?: string; opType?: string }) => void
  view_bound: (payload: ViewBoundPayload) => void
  measurement_draft: (payload: MeasurementDraftPayload) => void
  four_d_phase_index: (payload?: FourDPlaybackPhaseEvent) => void
  four_d_playback_state: (payload?: FourDPlaybackStateEvent) => void
}

interface ClientToServerEvents {
  set_view_size: (payload: {
    viewId: string
    opType: 'setSize'
    size: { width: number; height: number }
    imageFormat: ViewerImageTransportFormat
    sliceProtocol: 'slice-v1'
  }, callback: (response?: SocketAckPayload) => void) => void
  slice_request: (payload: SliceRequest, callback?: SocketAckCallback) => void
  bind_view: (payload: BindViewPayload, callback?: SocketAckCallback) => void
  first_frame_sync: (payload: FirstFrameSyncPayload, callback: (response: SocketAckPayload) => void) => void
  view_operation: (payload: ViewOperationPayload, callback?: SocketAckCallback) => void
  mpr_crosshair_state: (payload: ViewOperationPayload, callback?: SocketAckCallback) => void
  view_hover: (payload: ViewHoverPayload, complete: () => void) => void
  four_d_playback_start: (payload: FourDPlaybackStartRequest) => void
  four_d_playback_stop: (payload: FourDPlaybackStopRequest) => void
  four_d_playback_fps: (payload: FourDPlaybackFpsRequest) => void
  webrtc_3d_config: (payload: Record<string, never>, callback: (response: WebRtc3DConfigResponse) => void) => void
  webrtc_3d_offer: (
    payload: { viewId: string; sdp: string; type: RTCSdpType },
    callback: (response: WebRtc3DAnswerResponse) => void
  ) => void
  webrtc_3d_close: (payload: { viewId: string }, callback?: (response: SocketAckPayload) => void) => void
}

export type ViewerSocket = Socket<ServerToClientEvents, ClientToServerEvents>

let socket: ViewerSocket | null = null
const attachmentDeadlines = new WeakMap<ViewerSocket['io']['engine'], number>()
const conditionalFrameSessions = new WeakMap<ViewerSocket['io']['engine'], { sid: string; sync: 0 | 1 | 2 }>()
let nextBindingId = 0
type DraftHandler = (payload: MeasurementDraftPayload) => void
const measurementDraftHandlers = new Map<DraftHandler, DraftHandler>()
export const VIEWER_IMAGE_TRANSPORT_FORMAT: ViewerImageTransportFormat = 'webp'

export function connectSocket(origin: string): ViewerSocket {
  if (socket) {
    socket.disconnect()
  }

  const workspaceId = getWorkspaceId()
  socket = io(origin, {
    transports: ['websocket', 'polling'],
    forceNew: true,
    auth: reply => reply(usesSessionWorkspace(workspaceId, origin)
      ? { workspaceId, workspaceLifetime: 'session' }
      : { workspaceId })
  }) as ViewerSocket
  const manager = socket.io
  const target = socket
  target.on('connected', payload => {
    // A reconnect may switch servers. Trust only this engine and session.
    if (target !== socket || !payload?.sid || payload.sid !== target.id) return
    if (Array.isArray(payload.capabilities) && payload.capabilities.includes('conditional-first-frame-v1')) {
      conditionalFrameSessions.set(manager.engine, {
        sid: payload.sid,
        sync: payload.capabilities.includes('first-frame-sync-v2') ? 2 : payload.capabilities.includes('first-frame-sync-v1') ? 1 : 0
      })
    } else conditionalFrameSessions.delete(manager.engine)
  })
  manager.on('open', () => {
    const engine = manager.engine
    engine.on('data', data => {
      // Engine.IO strips the message prefix. Socket.IO binary events with
      // one attachment (51-) reserve the next message for the frame body.
      // Track only that interval, without parsing or retaining any metadata.
      if (typeof data === 'string' && data.startsWith('51-')) {
        // Size confirmation and first-pixel recovery must share one time
        // limit for the same body, even if both wait behind it.
        attachmentDeadlines.set(engine, performance.now() + FIRST_STACK_TRANSFER_LIMIT_MS)
      } else attachmentDeadlines.delete(engine)
    })
  })
  measurementDraftHandlers.forEach((handler) => {
    socket?.on('measurement_draft', handler)
  })

  return socket
}

export function getSocket(): ViewerSocket | null {
  return socket
}

export function supportsConditionalFirstFrame(): boolean {
  return !!socket?.connected && !!socket.id && conditionalFrameSessions.get(socket.io.engine)?.sid === socket.id
}

export function isReceivingBinaryEvent(): boolean {
  return !!socket?.connected && (attachmentDeadlines.get(socket.io.engine) ?? 0) > performance.now()
}

export function requestWebRtc3DConfig(): Promise<WebRtc3DConfigResponse> {
  if (!socket?.connected) {
    return Promise.reject(new Error('Socket is not connected'))
  }
  return new Promise((resolve, reject) => {
    socket!
      .timeout(VIEW_OPERATION_ACK_TIMEOUT_MS)
      .emit('webrtc_3d_config', {}, (error: Error | null, response?: WebRtc3DConfigResponse) => {
        if (error) {
          reject(error)
          return
        }
        resolve(response ?? { ok: false, message: 'Missing WebRTC configuration response' })
      })
  })
}

export function sendWebRtc3DOffer(
  viewId: string,
  description: RTCSessionDescriptionInit
): Promise<WebRtc3DAnswerResponse> {
  if (!socket?.connected || !description.sdp || !description.type) {
    return Promise.reject(new Error('Socket is not connected or WebRTC offer is incomplete'))
  }
  return new Promise((resolve, reject) => {
    socket!
      .timeout(VIEW_OPERATION_ACK_TIMEOUT_MS)
      .emit(
        'webrtc_3d_offer',
        { viewId, sdp: description.sdp!, type: description.type! },
        (error: Error | null, response?: WebRtc3DAnswerResponse) => {
          if (error) {
            reject(error)
            return
          }
          resolve(response ?? { ok: false, message: 'Missing WebRTC answer' })
        }
      )
  })
}

export function closeWebRtc3DTransport(viewId: string): void {
  if (!socket?.connected) {
    return
  }
  socket.emit('webrtc_3d_close', { viewId })
}

export function bindView(
  viewId: string, imageFormat: ViewerImageTransportFormat = VIEWER_IMAGE_TRANSPORT_FORMAT,
  render: 'always' | 'if-unbound' | 'share-initial' = 'always', onRetryAvailable?: (sync?: FirstFrameSync) => void
): Promise<void> | undefined {
  // rebindOpenViews requests a fresh frame after reconnect. Do not queue
  // another render on a disconnected socket for the same view.
  if (!socket?.connected || !viewId) {
    return
  }

  const payload: BindViewPayload = { viewId, imageFormat, sliceProtocol: isClientSlicesEnabled() ? 'slice-v1' : undefined }
  if (render === 'if-unbound') payload.renderIfUnbound = true
  // Remote reconnects can also meet an unfinished HTTP resize. Older
  // servers ignore the opt-in and keep their ordinary rebind behaviour.
  else if (!payload.sliceProtocol && (onRetryAvailable || render === 'share-initial')) payload.shareInitialResize = true
  if (onRetryAvailable && render === 'always') {
    const target = socket, session = target.id, engine = target.io.engine
    const numeric = !!payload.sliceProtocol
    const conditional = supportsConditionalFirstFrame()
    const syncVersion = conditional && conditionalFrameSessions.get(engine)?.sync
    // Only a reconnect still waiting for pixels can own a render check.
    // Keep the same short-lived ID for this emit and its optional sync.
    const attemptId = syncVersion === 2 ? ++nextBindingId : undefined
    if (attemptId !== undefined) payload.firstFrameAttemptId = attemptId
    const current = () => target === socket && target.connected && target.id === session &&
      target.io.engine === engine && isClientSlicesEnabled() === numeric
    let finish: (() => void) | undefined
    const acknowledgement = conditional ? new Promise<void>(resolve => { finish = resolve }) : undefined
    let settled = false
    target.timeout(BIND_VIEW_ACK_TIMEOUT_MS).emit('bind_view', payload, (error, response) => {
      if (settled) return
      settled = true
      finish?.()
      // A timed-out ACK on a sharing server cannot tell us whether the
      // reconnect requested independent pixels. Keep the original blank-pane
      // recovery in that case. A confirmed independent render consumes it.
      const retry = error ? conditional : response?.ok === true && response.sharedInitialResize === true
      if (!retry || !current()) return
      if (!error || !syncVersion) return onRetryAvailable()
      // Defer this round trip until the pane actually needs a retry. An ACK
      // follows frames already queued on this socket, unlike view_bound
      // which can be emitted before any pixels have been rendered.
      onRetryAvailable(timeoutMs => new Promise<boolean>(resolve => {
        const finishSync = () => resolve(current())
        if (!current() || timeoutMs <= 0) return finishSync()
        try {
          const check: FirstFrameSyncPayload = attemptId === undefined ? {} : { viewId, firstFrameAttemptId: attemptId }
          target.timeout(timeoutMs).emit('first_frame_sync', check, finishSync)
        } catch {
          // A failed probe must not consume the last chance to recover.
          finishSync()
        }
      }))
    })
    return acknowledgement
  }
  socket.emit('bind_view', payload)
}

export function bindViewSilently(viewId: string, imageFormat: ViewerImageTransportFormat = VIEWER_IMAGE_TRANSPORT_FORMAT): void {
  if (!socket || !viewId) {
    return
  }

  socket.emit('bind_view', { viewId, render: false, imageFormat, sliceProtocol: isClientSlicesEnabled() ? 'slice-v1' : undefined })
}

function confirmSilentBinding(target: ViewerSocket, payload: BindViewPayload, timeoutMs: number): Promise<boolean | undefined> {
  let onBound: ServerToClientEvents['view_bound'] | undefined
  return new Promise<boolean | undefined>(resolve => {
    // Older servers send only viewId. In that case rely on the original
    // ACK so an unrelated bind of the same view cannot confirm this one.
    if (payload.bindingId !== undefined) {
      onBound = event => {
        if (event?.viewId === payload.viewId && event.bindingId === payload.bindingId) resolve(true)
      }
      target.on('view_bound', onBound)
    }
    target.timeout(timeoutMs).emit('bind_view', payload, (error: Error | null, response?: SocketAckPayload) => {
      if (response?.ok === false) resolve(false)
      else resolve(!error && response?.ok === true ? true : undefined)
    })
  }).finally(() => {
    if (onBound) target.off('view_bound', onBound)
  })
}

export async function bindInitialViewWithAck(viewId: string, stillOpening: () => boolean): Promise<boolean> {
  const target = socket
  if (!target?.connected || !viewId) return false
  const session = target.id
  const engine = target.io.engine
  const numeric = isClientSlicesEnabled()
  const payload: BindViewPayload = {
    viewId, bindingId: ++nextBindingId, render: false, imageFormat: VIEWER_IMAGE_TRANSPORT_FORMAT,
    sliceProtocol: numeric ? 'slice-v1' : undefined
  }
  const current = () => target === socket && target.connected && target.id === session && target.io.engine === engine &&
    isClientSlicesEnabled() === numeric && stillOpening()

  // Missing ACKs do not tell us whether the server subscribed. Repeating
  // this silent, idempotent bind cannot render and shares the original budget.
  const deadline = performance.now() + BIND_VIEW_ACK_TIMEOUT_MS
  const first = await confirmSilentBinding(target, payload, BIND_VIEW_ACK_TIMEOUT_MS / 2)
  if (!current()) return false
  if (first !== undefined) return first
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) return false
  return await confirmSilentBinding(target, payload, remaining) === true && current()
}

// Legacy size confirmations have no request ID. Once a view is reused on
// the same connection, only the request-specific Socket.IO ACK is safe.
const socketSizeCounts = new WeakMap<object, Map<string, number>>()

/** Socket sizing subscribes this connection and requests a single frame. */
export async function requestInitialStackFrame(
  viewId: string,
  size: { width: number; height: number },
  stillOpening: () => boolean = () => true
): Promise<boolean> {
  const target = socket
  if (!target?.connected || !viewId || !isClientSlicesEnabled()) return false
  const session = target.id
  const engine = target.io.engine
  const counts = socketSizeCounts.get(engine) ?? new Map<string, number>()
  socketSizeCounts.set(engine, counts)
  counts.set(viewId, (counts.get(viewId) ?? 0) + 1)
  let onSized: ServerToClientEvents['view_ack'] | undefined
  const current = () => target === socket && target.connected && target.id === session &&
    target.io.engine === engine && isClientSlicesEnabled()
  const deadline = performance.now() + FIRST_STACK_TRANSFER_LIMIT_MS
  let timeout: ReturnType<typeof window.setTimeout> | undefined
  try {
    const accepted = await new Promise<boolean>(resolve => {
      const onTimeout = () => {
        if (!onSized) return
        // The early size notification can itself be stuck behind another
        // pane. Keep listening until the socket drains. An attachment alone
        // never confirms that the server sized this particular view.
        if (current() && stillOpening() && isReceivingBinaryEvent() && performance.now() < deadline) {
          timeout = window.setTimeout(onTimeout, 250)
        } else {
          resolve(false)
        }
      }
      // Both server generations confirm setSize before rendering. The
      // Socket.IO ACK follows the image, which can take longer than 1.5 s.
      onSized = event => {
        if (counts.get(viewId) === 1 && event?.viewId === viewId && event.success === true &&
            event.message === 'View size updated' && (event.opType === undefined || event.opType === 'setSize')) resolve(true)
      }
      target.on('view_ack', onSized)
      target.timeout(BIND_VIEW_ACK_TIMEOUT_MS / 2).emit('set_view_size', {
        viewId, size, opType: 'setSize', imageFormat: VIEWER_IMAGE_TRANSPORT_FORMAT, sliceProtocol: 'slice-v1'
      }, (error, response) => error ? onTimeout() : resolve(response?.ok !== false))
    })
    return accepted && current()
  } finally {
    window.clearTimeout(timeout)
    if (onSized) target.off('view_ack', onSized)
    onSized = undefined
  }
}

export function bindViewSilentlyWithAck(
  viewId: string,
  timeoutMs = BIND_VIEW_ACK_TIMEOUT_MS,
  imageFormat: ViewerImageTransportFormat = VIEWER_IMAGE_TRANSPORT_FORMAT
): Promise<boolean> {
  if (!socket || !viewId) {
    return Promise.resolve(false)
  }

  return confirmSilentBinding(socket, {
    viewId, render: false, imageFormat, sliceProtocol: isClientSlicesEnabled() ? 'slice-v1' : undefined
  }, timeoutMs).then(confirmed => confirmed === true)
}

export function rebindViewTransport(
  viewId: string,
  sliceProtocol: 'slice-v1' | undefined,
  timeoutMs = BIND_VIEW_ACK_TIMEOUT_MS,
  imageFormat: ViewerImageTransportFormat = VIEWER_IMAGE_TRANSPORT_FORMAT
): Promise<boolean> {
  if (!socket || !viewId) {
    return Promise.resolve(false)
  }

  return new Promise((resolve) => {
    socket
      ?.timeout(timeoutMs)
      .emit('bind_view', { viewId, render: true, imageFormat, sliceProtocol }, (error: Error | null, response?: { ok?: boolean }) => {
        resolve(!error && response?.ok !== false)
      })
  })
}

export function emitViewOperation(
  payload: ViewOperationPayload, onWindowRejected?: () => void,
  onSamplingApplied?: (revision: number | null | false) => void
): void {
  // MPR and fusion share the existing operation revision receipt.
  // Do not let Socket.IO buffer an uncertain change across connections.
  const watched = !!onSamplingApplied &&
    (payload.opType === 'scroll' || payload.opType === 'pseudocolor' || payload.opType === 'fusionConfig')
  if ((payload.opType === 'mprMipConfig' || watched) && !socket?.connected) return onSamplingApplied?.(false)
  // Never let Socket.IO replay a manual alignment or a tool toggle on reconnect.
  if ((payload.opType === 'fusionRegistration' || payload.fusionManualRegistration != null) && !socket?.connected) return
  if (imagingModeController.isViewportSuspended(payload.viewId)) {
    onWindowRejected?.()
    onSamplingApplied?.(false)
    return
  }
  // Cached slices may still handle operations locally. Never let Socket.IO
  // queue remote changes for a different session, even before bind_view.
  if (applyLocalSliceOperation(payload, onWindowRejected)) return
  const owner = socket
  const prepared = owner?.connected ? prepareSliceOperation(payload) : null
  if (!prepared || !socket?.connected || socket !== owner || !prepared.viewId) {
    onWindowRejected?.()
    return onSamplingApplied?.(false)
  }
  payload = prepared
  const wire = { ...payload, imageFormat: payload.imageFormat ?? VIEWER_IMAGE_TRANSPORT_FORMAT }
  if (onSamplingApplied && (watched || (payload.opType === 'mprMipConfig' && payload.actionType === 'end'))) {
    const session = socket
    const id = session.id
    session.timeout(VIEW_OPERATION_ACK_TIMEOUT_MS).emit('view_operation', wire,
      (error: Error | null, response?: SocketAckPayload) => {
        if (socket !== session || session.id !== id || !session.connected) return
        if (error || response?.ok !== true) return onSamplingApplied(false)
        const rev = response.mprRevision
        onSamplingApplied(rev == null ? null : Number.isSafeInteger(rev) && rev >= 0 ? rev : false)
      })
    return
  }
  if (payload.expectedWindowDomain !== undefined || payload.expectedPetUnit !== undefined) {
    // Never buffer a gesture for a replacement view. Observe terminal responses
    // asynchronously without adding an acknowledgement round trip to each move.
    if (onWindowRejected) {
      const session = socket
      const id = session.id
      session.timeout(VIEW_OPERATION_ACK_TIMEOUT_MS).emit('view_operation', wire,
        (error: Error | null, response?: SocketAckPayload) => {
          if (session !== socket || id !== session.id || response?.code === 'window-superseded') return
          if (error || response?.ok !== true) onWindowRejected()
        })
      return
    }
  }
  socket.emit('view_operation', wire)
}

export type SegmentationOutcome = 'applied' | 'unconfirmed' | 'invalid-region-geometry' |
  'segmentation-intensity-mismatch' | 'invalid-threshold-range' | 'stale-interaction'

// Only committed edits have a definitive server response. A coalesced move
// must never clear an error or confirm a result. Never enqueue on disconnect.
export function submitMprSegmentation(payload: ViewOperationPayload): Promise<SegmentationOutcome> {
  const session = socket
  const id = session?.id
  if (!session?.connected || !id || payload.opType !== 'mprSegmentation' || !payload.viewId ||
      !isVolumeDataVersion(payload.expectedSegmentationDataVersion) ||
      imagingModeController.isViewportSuspended(payload.viewId)) return Promise.resolve('unconfirmed')
  const prepared = prepareSliceOperation(payload)
  if (!prepared || prepared.expectedSegmentationDataVersion !== payload.expectedSegmentationDataVersion) {
    return Promise.resolve('unconfirmed')
  }
  const wire = { ...prepared, imageFormat: prepared.imageFormat ?? VIEWER_IMAGE_TRANSPORT_FORMAT }
  if (payload.actionType === 'move' || payload.actionType === 'start') {
    session.emit('view_operation', wire)
    return Promise.resolve('unconfirmed')
  }
  return new Promise(resolve => {
    session.timeout(15_000).emit('view_operation', wire, (error: Error | null, response?: SocketAckPayload) => {
      if (error || socket !== session || !session.connected || session.id !== id) return resolve('unconfirmed')
      if (response?.ok === true) return resolve('applied')
      switch (response?.code) {
        case 'invalid-region-geometry':
        case 'invalid-threshold-range':
        case 'segmentation-intensity-mismatch':
        case 'stale-interaction':
          return resolve(response.code)
        default:
          return resolve('unconfirmed')
      }
    })
  })
}

export function emitMprCrosshairState(payload: ViewOperationPayload): void {
  const prepared = prepareSliceOperation(payload)
  if (!prepared) return
  payload = prepared
  if (!socket || !payload.viewId) {
    return
  }
  socket.emit('mpr_crosshair_state', { ...payload, imageFormat: payload.imageFormat ?? VIEWER_IMAGE_TRANSPORT_FORMAT })
}

// A remote edit cannot be replayed on reconnect, or redirected to a newly
// negotiated local slice. Uncertain delivery must never trigger an auto-retry.
export function emitCheckedDrawing(
  payload: ViewOperationPayload, expectedFrameId: string, timeoutMs = VIEW_OPERATION_ACK_TIMEOUT_MS
): Promise<'accepted' | 'changed' | 'unconfirmed'> {
  const session = socket
  const id = session?.id
  if (!session?.connected || !id || !payload.viewId || !expectedFrameId.trim() || expectedFrameId.length > 128 ||
      (payload.opType !== 'measurement' && payload.opType !== 'annotation') ||
      imagingModeController.isViewportSuspended(payload.viewId) || getSliceViewport(payload.viewId)) {
    return Promise.resolve('unconfirmed')
  }
  return new Promise(resolve => {
    session.timeout(timeoutMs).emit('view_operation', {
      ...payload, expectedFrameId, imageFormat: payload.imageFormat ?? VIEWER_IMAGE_TRANSPORT_FORMAT
    }, (error: Error | null, response?: SocketAckPayload) => {
      if (error || socket !== session || session.id !== id || !session.connected) return resolve('unconfirmed')
      if (response?.ok === false && response.code === 'displayed-frame-changed') return resolve('changed')
      resolve(response?.ok === true && response.frameId === expectedFrameId ? 'accepted' : 'unconfirmed')
    })
  })
}

export function emitViewOperationWithAck(payload: ViewOperationPayload, timeoutMs = VIEW_OPERATION_ACK_TIMEOUT_MS): Promise<boolean> {
  if (imagingModeController.isViewportSuspended(payload.viewId)) return Promise.resolve(false)
  const checkedSave = payload.expectedRegistration != null
  const clipToken = payload.volumeClipToken
  const checkSession = checkedSave || clipToken != null || payload.fusionRegistrationFile != null
  const session = socket
  const sessionId = session?.id
  if (checkSession && (!session?.connected || !sessionId)) return Promise.resolve(false)
  if (!checkSession && applyLocalSliceOperation(payload)) return Promise.resolve(true)
  if (!session?.connected) return Promise.resolve(false)
  const prepared = prepareSliceOperation(payload)
  if (!prepared || (checkedSave && !prepared.expectedRegistration) ||
    (clipToken != null && prepared.volumeClipToken !== clipToken)) return Promise.resolve(false)
  payload = prepared
  if (socket !== session || !session.connected || !payload.viewId) return Promise.resolve(false)

  return new Promise((resolve) => {
    session.timeout(timeoutMs)
      .emit('view_operation', { ...payload, imageFormat: payload.imageFormat ?? VIEWER_IMAGE_TRANSPORT_FORMAT }, (error: Error | null, response?: SocketAckPayload) => {
        resolve(!error && socket === session && session.connected && session.id === sessionId && (checkSession
          ? response?.ok === true && (!checkedSave || response.registrationChecked === true) &&
            (clipToken == null || response.volumeClipToken === clipToken)
          : response?.ok !== false))
      })
  })
}

export function emitViewHover(payload: ViewHoverPayload, complete: () => void): boolean {
  const target = socket
  const session = target?.id
  if (!target?.connected || !session || !payload.viewId) return false
  target.emit('view_hover', payload, () => {
    // A failed read emits image_error instead of hover_info. Only the matching
    // Socket.IO acknowledgement proves this particular read has finished.
    if (target === socket && target.connected && target.id === session) complete()
  })
  return true
}

export function emitFourDPlaybackStart(payload: FourDPlaybackStartRequest): void {
  if (!socket || !payload.tabKey) {
    return
  }
  socket.emit('four_d_playback_start', payload)
}

export function emitFourDPlaybackStop(payload: FourDPlaybackStopRequest): void {
  if (!socket || !payload.tabKey) {
    return
  }
  socket.emit('four_d_playback_stop', payload)
}

export function emitFourDPlaybackFps(payload: FourDPlaybackFpsRequest): void {
  if (!socket || !payload.tabKey) {
    return
  }
  socket.emit('four_d_playback_fps', payload)
}

export function onMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void {
  if (measurementDraftHandlers.has(handler)) return
  onLocalMeasurementDraft(handler)
  const checked: DraftHandler = payload => {
    if (!payload?.viewId || !payload.viewportKey || !payload.frameId) return
    const frame = getDrawingFrameIdentity(payload.viewId, payload.viewportKey)
    if (frame?.mode === 'remote' && frame.supportsFrameCheck && frame.frameId === payload.frameId) handler(payload)
  }
  measurementDraftHandlers.set(handler, checked)
  socket?.on('measurement_draft', checked)
}

export function offMeasurementDraft(handler: (payload: MeasurementDraftPayload) => void): void {
  offLocalMeasurementDraft(handler)
  const checked = measurementDraftHandlers.get(handler)
  measurementDraftHandlers.delete(handler)
  if (checked) socket?.off('measurement_draft', checked)
}
