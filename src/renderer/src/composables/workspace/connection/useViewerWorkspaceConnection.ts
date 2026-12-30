import { ref, type Ref } from 'vue'
import { connectSocket, getSocket, type ServerToClientEvents } from '../../../services/socket'
import { getWorkspaceId } from '../../../services/workspaceIdentity'
import { setApiBaseURL } from '../../../services/apiBase'
import type { ConnectionState, FourDPlaybackPhaseEvent, FourDPlaybackStateEvent, ViewHoverResponse, ViewProgressInfo } from '../../../types/viewer'

interface ViewerWorkspaceConnectionOptions {
  backendOrigin: Ref<string>
  isCurrentOwner?: () => boolean
  onConnected: (current: () => boolean) => void | Promise<void>
  onWorkspaceExpired?: () => void
  onViewUnavailable?: (viewId: string) => void
  onDisconnected: () => void
  onReconnecting: () => void
  onImageUpdate: ServerToClientEvents['image_update']
  onSliceResult?: ServerToClientEvents['slice_result']
  discardPendingMprBatches?: () => void
  onImageMetadataUpdate: ServerToClientEvents['image_update_metadata']
  onMprStateUpdate: ServerToClientEvents['mpr_state_update']
  onViewProgress: (payload: ViewProgressInfo | undefined) => void
  onHoverInfo: (payload: ViewHoverResponse | undefined) => void
  onImageError: (error: { message?: string } | undefined) => void
  onFourDPhaseIndex: (payload: FourDPlaybackPhaseEvent | undefined) => void
  onFourDPlaybackState: (payload: FourDPlaybackStateEvent | undefined) => void
}

export function useViewerWorkspaceConnection(options: ViewerWorkspaceConnectionOptions) {
  const connectionState = ref<ConnectionState>('idle')
  let generation = 0
  let ownedSocket: ReturnType<typeof connectSocket> | undefined
  let receiveSlice: ServerToClientEvents['slice_result'] | undefined
  let releaseFrames: (() => void) | undefined

  // Socket.IO can flush a buffered server announcement before its local
  // connect event. Listen for the lifetime of this socket, independently of
  // the frame handlers, and accept one verified announcement per session.
  let confirmed: { scope: string; generation: string } | undefined
  let confirmedSid: string | undefined
  const handleAnnouncement: ServerToClientEvents['connected'] = payload => {
    const socket = ownedSocket
    if (!socket?.connected || socket !== getSocket() || !socket.id || socket.id === confirmedSid ||
        payload?.sid !== socket.id || options.isCurrentOwner?.() === false ||
        !payload.workspaceId || payload.workspaceId !== getWorkspaceId() ||
        typeof payload.workspaceGeneration !== 'string' || !/^[a-f0-9]{32}$/.test(payload.workspaceGeneration)) return
    const scope = JSON.stringify([options.backendOrigin.value, payload.workspaceId])
    const replaced = confirmed?.scope === scope && confirmed.generation !== payload.workspaceGeneration
    confirmedSid = socket.id
    confirmed = { scope, generation: payload.workspaceGeneration }
    if (replaced) options.onWorkspaceExpired?.()
  }

  function updateConnectionState(state: ConnectionState): void {
    connectionState.value = state
  }

  function configureBackendOrigin(origin: string): void {
    setApiBaseURL(`${origin}/api/v1`)
  }

  function bindFrameSession(socket: ReturnType<typeof connectSocket>, current: () => boolean): void {
    const guard = <T extends unknown[]>(handler: (...args: T) => void) => (...args: T) => {
      if (current()) handler(...args)
    }
    const onImageUpdate = guard(options.onImageUpdate)
    const onImageMetadataUpdate = guard(options.onImageMetadataUpdate)
    const onMprStateUpdate = guard(options.onMprStateUpdate)
    const onViewProgress = guard(options.onViewProgress)
    const onImageError = guard(options.onImageError)
    const onRenderError: ServerToClientEvents['render_error'] = guard(error => {
      if (error?.code !== 'view-unavailable') return options.onImageError(error)
      if (confirmed && confirmedSid === socket.id && error.workspaceGeneration === confirmed.generation &&
          typeof error.viewId === 'string' && error.viewId) options.onViewUnavailable?.(error.viewId)
    })
    const onFourDPhaseIndex = guard(options.onFourDPhaseIndex)
    const onFourDPlaybackState = guard(options.onFourDPlaybackState)
    const onHoverInfo = guard(options.onHoverInfo)
    socket.on('image_update', onImageUpdate)
    socket.on('image_update_metadata', onImageMetadataUpdate)
    socket.on('mpr_state_update', onMprStateUpdate)
    socket.on('view_progress', onViewProgress)
    socket.on('image_error', onImageError)
    socket.on('render_error', onRenderError)
    socket.on('slice_error', onImageError)
    socket.on('four_d_phase_index', onFourDPhaseIndex)
    socket.on('four_d_playback_state', onFourDPlaybackState)
    socket.on('hover_info', onHoverInfo)
    releaseFrames = () => {
      socket.off('image_update', onImageUpdate)
      socket.off('image_update_metadata', onImageMetadataUpdate)
      socket.off('mpr_state_update', onMprStateUpdate)
      socket.off('view_progress', onViewProgress)
      socket.off('image_error', onImageError)
      socket.off('render_error', onRenderError)
      socket.off('slice_error', onImageError)
      socket.off('four_d_phase_index', onFourDPhaseIndex)
      socket.off('four_d_playback_state', onFourDPlaybackState)
      socket.off('hover_info', onHoverInfo)
    }
  }

  function releaseSliceSession(socket: ReturnType<typeof connectSocket>): void {
    releaseFrames?.()
    releaseFrames = undefined
    if (receiveSlice) socket.off('slice_result', receiveSlice)
    receiveSlice = undefined
    options.discardPendingMprBatches?.()
  }

  function handleSocketConnect(): void {
    const session = ++generation
    const socket = getSocket()
    if (!socket || socket !== ownedSocket) return
    const sid = socket.id
    const current = () => session === generation && connectionState.value === 'connected' &&
      socket === ownedSocket && socket === getSocket() && socket.id === sid && options.isCurrentOwner?.() !== false
    releaseSliceSession(socket)
    bindFrameSession(socket, current)
    const publish = options.onSliceResult
    if (publish) {
      receiveSlice = (header, binary) => {
        if (current() && socket.connected) {
          publish(header, binary)
        }
      }
      socket.on('slice_result', receiveSlice)
    }
    updateConnectionState('connected')
    void options.onConnected(current)
  }

  function handleSocketDisconnect(): void {
    confirmedSid = undefined
    if (ownedSocket && getSocket() === ownedSocket) releaseSliceSession(ownedSocket)
    updateConnectionState('disconnected')
    options.onDisconnected()
  }

  function handleSocketReconnectAttempt(): void {
    updateConnectionState('reconnecting')
    options.onReconnecting()
  }

  function handleSocketReconnectError(): void {
    updateConnectionState('reconnecting')
    options.onReconnecting()
  }

  function handleSocketReconnectFailed(): void {
    updateConnectionState('disconnected')
    options.onDisconnected()
  }

  function cleanupSocketListeners(retire = false): void {
    confirmedSid = undefined
    if (retire) confirmed = undefined
    generation++
    const socket = getSocket()
    if (!socket || socket !== ownedSocket) {
      return
    }
    ownedSocket = undefined

    socket.off('connected', handleAnnouncement)
    socket.off('connect', handleSocketConnect)
    socket.off('disconnect', handleSocketDisconnect)
    socket.io.off('reconnect_attempt', handleSocketReconnectAttempt)
    socket.io.off('reconnect_error', handleSocketReconnectError)
    socket.io.off('reconnect_failed', handleSocketReconnectFailed)
    releaseSliceSession(socket)
    // A transport with buffered commands must not reconnect to a replacement
    // process which happens to start listening on the same port.
    if (retire) socket.disconnect()
  }

  function connectBackend(): void {
    cleanupSocketListeners()
    updateConnectionState('connecting')
    configureBackendOrigin(options.backendOrigin.value)

    const socket = connectSocket(options.backendOrigin.value)
    ownedSocket = socket
    socket.on('connected', handleAnnouncement)
    socket.on('connect', handleSocketConnect)
    socket.on('disconnect', handleSocketDisconnect)
    socket.io.on('reconnect_attempt', handleSocketReconnectAttempt)
    socket.io.on('reconnect_error', handleSocketReconnectError)
    socket.io.on('reconnect_failed', handleSocketReconnectFailed)
  }

  return {
    cleanupSocketListeners,
    configureBackendOrigin,
    connectBackend,
    connectionState,
    updateConnectionState
  }
}
