import { readonly, ref, shallowReactive } from 'vue'
import { viewerDiagnostic } from './viewerDiagnostic'
import {
  bindView,
  closeWebRtc3DTransport,
  requestWebRtc3DConfig,
  sendWebRtc3DOffer,
  type WebRtc3DConfigResponse
} from './socket'

export type ThreeDWebRtcState = 'idle' | 'connecting' | 'connected' | 'failed'
export type ThreeDTransportMode = 'webp' | 'webrtc'

interface PeerEntry {
  peer: RTCPeerConnection | null
}

const peers = new Map<string, PeerEntry>()
const referenceCounts = new Map<string, number>()
const streams = shallowReactive(new Map<string, MediaStream>())
const states = shallowReactive(new Map<string, ThreeDWebRtcState>())
const finalStillViewIds = shallowReactive(new Set<string>())
const videoReadyViewIds = shallowReactive(new Set<string>())
interface PendingVideoFrame {
  generation: number
  remainingFrames: number
}
const pendingVideoFrames = shallowReactive(new Map<string, PendingVideoFrame>())
const configuredTransport = ref<ThreeDTransportMode>('webp')
export const threeDTransportMode = readonly(configuredTransport)
let serverConfig: WebRtc3DConfigResponse | null = null
let configRequest: { current: () => boolean; promise: Promise<ThreeDTransportMode> } | null = null
// A delayed video callback can outlive the peer and its view ID.
let nextVideoFrameGeneration = 0

type LowLatencyRtpReceiver = RTCRtpReceiver & { playoutDelayHint?: number | null }

function configureReceiverForLowLatency(receiver: RTCRtpReceiver | undefined): void {
  if (!receiver) {
    return
  }
  const lowLatencyReceiver = receiver as LowLatencyRtpReceiver
  try {
    lowLatencyReceiver.playoutDelayHint = 0
  } catch {
    // Browser does not expose the optional WebRTC playout hint.
  }
  try {
    lowLatencyReceiver.jitterBufferTarget = 0
  } catch {
    // Chromium-only experimental property; absence is harmless.
  }
}

function waitForIceGatheringComplete(peer: RTCPeerConnection, timeoutMs = 5000): Promise<void> {
  if (peer.iceGatheringState === 'complete') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const timeout = window.setTimeout(finish, timeoutMs)
    function finish(): void {
      window.clearTimeout(timeout)
      peer.removeEventListener('icegatheringstatechange', handleStateChange)
      resolve()
    }
    function handleStateChange(): void {
      if (peer.iceGatheringState === 'complete') {
        finish()
      }
    }
    peer.addEventListener('icegatheringstatechange', handleStateChange)
  })
}

function disposeLocalPeer(viewId: string): void {
  const entry = peers.get(viewId)
  peers.delete(viewId)
  streams.delete(viewId)
  finalStillViewIds.delete(viewId)
  videoReadyViewIds.delete(viewId)
  pendingVideoFrames.delete(viewId)
  if (entry?.peer) {
    entry.peer.ontrack = null
    entry.peer.onconnectionstatechange = null
    entry.peer.close()
  }
}

async function establish(viewId: string): Promise<void> {
  if (configuredTransport.value !== 'webrtc' || !viewId || peers.has(viewId) || typeof RTCPeerConnection === 'undefined') {
    if (typeof RTCPeerConnection === 'undefined') {
      states.set(viewId, 'failed')
    }
    return
  }

  // Reserve the view before negotiation. A reconnect may reuse the same
  // view ID while this peer is still gathering ICE or awaiting an answer.
  const entry: PeerEntry = { peer: null }
  peers.set(viewId, entry)
  const current = (): boolean => peers.get(viewId) === entry
  states.set(viewId, 'connecting')
  try {
    const config = serverConfig ?? await requestWebRtc3DConfig()
    if (!current()) return
    if (!config.ok) {
      throw new Error(config.message || 'WebRTC configuration was rejected')
    }
    if ((referenceCounts.get(viewId) ?? 0) <= 0) {
      return
    }

    const peer = new RTCPeerConnection({ iceServers: config.iceServers ?? [] })
    entry.peer = peer
    peer.addTransceiver('video', { direction: 'recvonly' })
    peer.ontrack = (event) => {
      if (!current()) {
        return
      }
      configureReceiverForLowLatency(event.receiver)
      const stream = event.streams[0] ?? new MediaStream([event.track])
      streams.set(viewId, stream)
      states.set(viewId, 'connected')
    }
    peer.onconnectionstatechange = () => {
      if (!current()) {
        return
      }
      if (peer.connectionState === 'connected') {
        states.set(viewId, 'connected')
        // The render requested immediately after SDP exchange may have used
        // WebP while ICE/DTLS was still connecting. Request the first frame
        // again now that the video transport can receive it.
        bindView(viewId)
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        states.set(viewId, 'failed')
        streams.delete(viewId)
      }
    }

    const offer = await peer.createOffer()
    if (!current()) return
    await peer.setLocalDescription(offer)
    if (!current()) return
    await waitForIceGatheringComplete(peer)
    if (!current()) return
    const answer = await sendWebRtc3DOffer(viewId, peer.localDescription ?? offer)
    if (!current()) return
    if (!answer.ok || !answer.sdp || !answer.type) {
      throw new Error(answer.message || 'WebRTC answer was rejected')
    }
    await peer.setRemoteDescription({ sdp: answer.sdp, type: answer.type })
    if (current() && (referenceCounts.get(viewId) ?? 0) > 0) {
      bindView(viewId)
    }
  } catch (error) {
    if (!current()) return
    console.warn(viewerDiagnostic('3D WebRTC transport failed. Continuing with WebP.', error))
    disposeLocalPeer(viewId)
    states.set(viewId, 'failed')
    closeWebRtc3DTransport(viewId)
    if ((referenceCounts.get(viewId) ?? 0) > 0) {
      bindView(viewId)
    }
  }
}

export function acquireThreeDWebRtcTransport(viewId: string): void {
  if (!viewId) {
    return
  }
  referenceCounts.set(viewId, (referenceCounts.get(viewId) ?? 0) + 1)
  if (configuredTransport.value === 'webrtc') {
    void establish(viewId)
  }
}

export function initializeThreeDTransport(current: () => boolean = () => true): Promise<ThreeDTransportMode> {
  if (configRequest?.current()) {
    return configRequest.promise
  }
  const promise = requestWebRtc3DConfig()
    .then((config) => {
      if (!current()) return configuredTransport.value
      serverConfig = config
      configuredTransport.value = config.ok && config.transport === 'webrtc' ? 'webrtc' : 'webp'
      if (configuredTransport.value === 'webp') {
        closeAllThreeDWebRtcTransports()
      }
      return configuredTransport.value
    })
    .catch(() => {
      if (!current()) return configuredTransport.value
      serverConfig = null
      configuredTransport.value = 'webp'
      closeAllThreeDWebRtcTransports()
      return 'webp' as const
    })
    .finally(() => {
      if (configRequest?.promise === promise) configRequest = null
    })
  configRequest = { current, promise }
  return promise
}

export function releaseThreeDWebRtcTransport(viewId: string): void {
  if (!viewId) {
    return
  }
  const nextCount = Math.max(0, (referenceCounts.get(viewId) ?? 1) - 1)
  if (nextCount > 0) {
    referenceCounts.set(viewId, nextCount)
    return
  }
  referenceCounts.delete(viewId)
  disposeLocalPeer(viewId)
  states.delete(viewId)
  closeWebRtc3DTransport(viewId)
}

export function getThreeDWebRtcStream(viewId: string | null | undefined): MediaStream | null {
  return viewId ? streams.get(viewId) ?? null : null
}

export function getThreeDWebRtcState(viewId: string | null | undefined): ThreeDWebRtcState {
  return viewId ? states.get(viewId) ?? 'idle' : 'idle'
}

export interface ThreeDFrameTransportUpdate {
  viewId?: string | null
  imageTransport?: 'webrtc' | 'webp-final' | 'webp' | null
  fastPreview?: boolean
}

/**
 * WebRTC owns interactive 3D pixels. A settled lossless WebP stays above it
 * until the browser presents the announced preview frame, regardless of
 * whether that preview came from rotate, pan, zoom, or another operation.
 */
export function applyThreeDFrameTransportUpdate(update: ThreeDFrameTransportUpdate): void {
  const viewId = update.viewId
  if (!viewId) {
    return
  }
  if (update.imageTransport === 'webp-final') {
    finalStillViewIds.add(viewId)
    pendingVideoFrames.delete(viewId)
  } else if (update.imageTransport === 'webrtc' && update.fastPreview === true) {
    // Metadata and video travel over different transports. Keep the settled
    // still above the video until the browser presents the announced frame;
    // otherwise the decoder's previous mode/clip frame flashes briefly.
    if (pendingVideoFrames.has(viewId)) {
      return
    }
    if (!finalStillViewIds.has(viewId) && videoReadyViewIds.has(viewId)) {
      return
    }
    const generation = ++nextVideoFrameGeneration
    pendingVideoFrames.set(viewId, { generation, remainingFrames: 2 })
  }
}

export function getPendingThreeDVideoFrameGeneration(
  viewId: string | null | undefined
): number | null {
  return viewId ? pendingVideoFrames.get(viewId)?.generation ?? null : null
}

export function acknowledgeThreeDVideoFrame(
  viewId: string | null | undefined,
  generation: number
): boolean {
  if (!viewId) {
    return false
  }
  const pending = pendingVideoFrames.get(viewId)
  if (!pending || pending.generation !== generation) {
    return false
  }
  if (pending.remainingFrames > 1) {
    pendingVideoFrames.set(viewId, {
      generation,
      remainingFrames: pending.remainingFrames - 1
    })
    return false
  }
  pendingVideoFrames.delete(viewId)
  videoReadyViewIds.add(viewId)
  finalStillViewIds.delete(viewId)
  return true
}

export function hasPresentedThreeDVideoFrame(viewId: string | null | undefined): boolean {
  return Boolean(viewId && videoReadyViewIds.has(viewId))
}

export function shouldShowThreeDStillFrame(viewId: string | null | undefined): boolean {
  return Boolean(
    viewId &&
    (finalStillViewIds.has(viewId) || !videoReadyViewIds.has(viewId))
  )
}

export function shouldShowThreeDFinalStill(viewId: string | null | undefined): boolean {
  return Boolean(viewId && finalStillViewIds.has(viewId))
}

export function restartThreeDWebRtcTransports(): void {
  if (configuredTransport.value !== 'webrtc') {
    return
  }
  for (const viewId of referenceCounts.keys()) {
    disposeLocalPeer(viewId)
    states.set(viewId, 'idle')
    void establish(viewId)
  }
}

export function closeAllThreeDWebRtcTransports(): void {
  for (const viewId of peers.keys()) {
    disposeLocalPeer(viewId)
  }
  streams.clear()
  states.clear()
  finalStillViewIds.clear()
  videoReadyViewIds.clear()
  pendingVideoFrames.clear()
}
