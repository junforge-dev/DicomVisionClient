import { watch, type ComputedRef } from 'vue'
import throttle from 'lodash/throttle'
import { isCoordinateLine } from '../../ui/viewportCoordinates'
import type { CornerInfo, ViewHoverResponse, ViewerTabItem } from '../../../types/viewer'
import { imagingModeController, type RemoteFrameIdentity } from '../../../rendering/modes/imagingMode'
import { emitViewHover } from '../../../services/socket'
import { isCompareStackPaneKey, isFusionPaneKey, isMprViewportKey } from '../views/viewerWorkspaceTabs'
import {
  isMprLikeViewType,
  isStackLikeViewType,
  resolveViewIdForTabViewport
} from '../views/viewerViewportTargets'

const HOVER_EMIT_THROTTLE_MS = 30
const EMPTY_HOVER_CORNER_LINE = `X:${' '.repeat(4)} Y:${' '.repeat(4)} ${' '.repeat(6)} ${' '.repeat(2)}`

export interface HoverCornerSample {
  displayText: string
}

// A touch probe is a one-shot read of the displayed frame. It must share
// the pointer queue because same-frame socket replies carry no request ID.
export interface HoverViewportChange {
  viewportKey: string
  x: number | null
  y: number | null
  row?: number | null
  col?: number | null
  probe?: {
    viewId: string
    frameId: string
    dataVersion: string
    numeric?: boolean
    accept: (reply: ViewHoverResponse | null) => void
  } | null
}

interface HoverPosition {
  viewportKey: string
  x: number
  y: number
  probe?: HoverViewportChange['probe']
}

interface RemoteRead {
  position: HoverPosition
  identity?: RemoteFrameIdentity
}

interface ViewerWorkspaceHoverOptions {
  activeTab: ComputedRef<ViewerTabItem | null>
  activeViewportKey: { value: string }
  sampleNumericHover: (viewId: string, x: number, y: number) => ViewHoverResponse | null
  updateHoverCornerInfoByViewId: (viewId: string, sample: HoverCornerSample) => void
}

export function useViewerWorkspaceHover(options: ViewerWorkspaceHoverOptions) {
  const hoverPositions = new Map<string, HoverPosition>()
  const inFlight = new Map<string, RemoteRead>()
  const emitters = new Map<string, ReturnType<typeof createEmitter>>()
  const numericSources = new Map<string, string>()
  const lastHoverSamplesByViewId = new Map<string, HoverCornerSample>()

  function forgetPosition(viewId: string): void {
    // Keep the pending ticket until its reply drains. An old same-frame
    // response has no request ID and could otherwise match a returning cursor.
    emitters.get(viewId)?.cancel()
    emitters.delete(viewId)
    hoverPositions.delete(viewId)
  }

  function clearReadout(viewId: string): void {
    if (lastHoverSamplesByViewId.delete(viewId)) {
      options.updateHoverCornerInfoByViewId(viewId, { displayText: EMPTY_HOVER_CORNER_LINE })
    }
  }

  watch([
    () => options.activeTab.value?.key,
    () => options.activeViewportKey.value,
    () => {
      const tab = options.activeTab.value
      return tab && resolveHoverViewId(tab, options.activeViewportKey.value)
    }
  ], () => {
    for (const viewId of hoverPositions.keys()) {
      forgetPosition(viewId)
      if (!numericSources.has(viewId)) clearReadout(viewId)
    }
  }, { flush: 'sync' })

  function isActive(viewId: string, position: HoverPosition): boolean {
    const tab = options.activeTab.value
    return !!tab && resolveHoverViewId(tab, position.viewportKey) === viewId
  }

  function createEmitter(viewId: string) {
    return throttle(() => {
      const position = hoverPositions.get(viewId)
      if (!position || !isActive(viewId, position)) return
      const { x, y, probe } = position
      const local = probe ? null : options.sampleNumericHover(viewId, x, y)
      if (local) {
        publishSample(local)
        return
      }
      if (inFlight.has(viewId) || numericSources.has(viewId)) return
      const identity = imagingModeController.getRemoteFrameIdentity(viewId)
      if (probe && (probe.frameId !== identity?.frameId || probe.dataVersion !== identity.dataVersion)) {
        forgetPosition(viewId)
        return
      }
      const request = { position, identity }
      inFlight.set(viewId, request)
      if (!emitViewHover({ viewId, x, y, ...identity }, () => finishRead(viewId, request))) {
        finishRead(viewId, request)
      }
    }, HOVER_EMIT_THROTTLE_MS)
  }

  function scheduleHover(viewId: string): void {
    let emit = emitters.get(viewId)
    if (!emit) {
      emit = createEmitter(viewId)
      emitters.set(viewId, emit)
    }
    emit()
  }

  function finishRead(viewId: string, sent: RemoteRead, reply?: ViewHoverResponse): void {
    if (inFlight.get(viewId) !== sent) return
    inFlight.delete(viewId)
    const latest = hoverPositions.get(viewId)
    if (!latest || numericSources.has(viewId) || !isActive(viewId, latest)) return
    if (latest !== sent.position) scheduleHover(viewId)
    else if (latest.probe) {
      forgetPosition(viewId)
      latest.probe.accept(reply ?? null)
    } else if (reply) publishSample(reply)
  }

  function stripHoverCornerInfo(cornerInfo: CornerInfo): CornerInfo {
    const tags = { ...(cornerInfo.tags ?? {}) }
    delete tags.coordinates
    return {
      ...cornerInfo,
      bottomRight: cornerInfo.bottomRight.filter((line) => !isCoordinateLine(line)),
      tags
    }
  }

  function formatHoverCornerLine(sample: HoverCornerSample | null | undefined): string {
    return sample?.displayText || EMPTY_HOVER_CORNER_LINE
  }

  function withHoverCornerInfo(cornerInfo: CornerInfo, sample: HoverCornerSample | null = null): CornerInfo {
    const bottomRight = cornerInfo.bottomRight.filter((line) => !isCoordinateLine(line))
    const nextCoordinateLine = formatHoverCornerLine(sample)
    bottomRight.push(nextCoordinateLine)
    return {
      ...cornerInfo,
      bottomRight,
      tags: {
        ...(cornerInfo.tags ?? {}),
        coordinates: [nextCoordinateLine]
      }
    }
  }

  function normalizeHoverSample(payload: ViewHoverResponse): HoverCornerSample | null {
    const displayText = String(payload.displayText || '').trim()
    if (!displayText) {
      return null
    }
    return { displayText }
  }

  function handleHoverInfo(payload: ViewHoverResponse | undefined): void {
    if (!payload?.viewId) return
    const sent = inFlight.get(payload.viewId)
    if (!sent) return
    // A stale result or a reply for the requested former frame completes the
    // read even if its ACK is lost. Never apply it to the current frame.
    if (!payload.stale && !imagingModeController.shouldAcceptRemoteHover(payload.viewId, payload, sent.identity)) return
    const current = imagingModeController.shouldAcceptRemoteHover(payload.viewId, payload)
    finishRead(payload.viewId, sent, current ? payload : undefined)
  }

  function publishSample(payload: ViewHoverResponse): void {
    const sample = normalizeHoverSample(payload)
    if (!sample) {
      if (payload.pixelValue === null) {
        lastHoverSamplesByViewId.delete(payload.viewId)
        options.updateHoverCornerInfoByViewId(payload.viewId, { displayText: EMPTY_HOVER_CORNER_LINE })
      }
      return
    }
    lastHoverSamplesByViewId.set(payload.viewId, sample)
    options.updateHoverCornerInfoByViewId(payload.viewId, sample)
  }

  function resolveHoverViewId(tab: ViewerTabItem, viewportKey: string): string {
    // A retired slot must not fall back to the first visible image.
    if (tab.viewType === 'Layout') return tab.layoutSlots?.find(slot => slot.id === viewportKey)?.viewId ?? ''
    if (tab.viewType === 'CompareStack' && !isCompareStackPaneKey(viewportKey)) return ''
    if (tab.viewType === 'PETCTFusion' && !isFusionPaneKey(viewportKey)) return ''
    if (isMprLikeViewType(tab.viewType) && !isMprViewportKey(viewportKey)) return ''
    if ((tab.viewType === 'Stack' || tab.viewType === 'PET') && viewportKey !== 'single') return ''
    return resolveViewIdForTabViewport(tab, viewportKey)
  }

  function handleHoverViewportChange(payload: HoverViewportChange): void {
    const tab = options.activeTab.value
    if (!tab || (!isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType))) {
      return
    }

    const resolvedViewportKey = payload.viewportKey || options.activeViewportKey.value
    const viewId = resolveHoverViewId(tab, resolvedViewportKey)
    if (!viewId) {
      return
    }

    const { probe } = payload
    if (probe && probe.viewId !== viewId) return
    if (payload.x == null || payload.y == null) {
      forgetPosition(viewId)
      if (probe === null || isMprLikeViewType(tab.viewType) || tab.viewType === 'PETCTFusion') clearReadout(viewId)
      return
    }

    if (probe) {
      clearReadout(viewId)
      if (probe.numeric) {
        forgetPosition(viewId)
        probe.accept(options.sampleNumericHover(viewId, payload.x, payload.y))
        return
      }
    }
    const previous = hoverPositions.get(viewId)
    if (!numericSources.has(viewId) && (previous?.x !== payload.x || previous.y !== payload.y)) {
      clearReadout(viewId)
    }
    hoverPositions.set(viewId, { viewportKey: resolvedViewportKey, x: payload.x, y: payload.y, probe })
    scheduleHover(viewId)
  }

  function refreshRemoteHover(viewId: string): void {
    numericSources.delete(viewId)
    clearReadout(viewId)
    const position = hoverPositions.get(viewId)
    if (!position) return
    if (position.probe || !isActive(viewId, position) || !imagingModeController.getRemoteFrameIdentity(viewId)?.frameId) {
      forgetPosition(viewId)
      return
    }
    hoverPositions.set(viewId, { ...position })
    scheduleHover(viewId)
  }

  // A wheel gesture can replace the sampled plane without moving the pointer.
  // Refresh the value before the same image update builds its corner labels.
  function refreshNumericHover(viewId: string, source: string): void {
    const position = hoverPositions.get(viewId)
    const changed = numericSources.get(viewId) !== source
    numericSources.set(viewId, source)
    if (position?.probe) {
      forgetPosition(viewId)
      lastHoverSamplesByViewId.delete(viewId)
      return
    }
    if (!position && !changed) return
    const value = position && options.sampleNumericHover(viewId, position.x, position.y)
    const next = value && normalizeHoverSample(value)
    if (next) lastHoverSamplesByViewId.set(viewId, next)
    else lastHoverSamplesByViewId.delete(viewId)
  }

  function resetRemoteHover(): void {
    inFlight.clear()
    for (const viewId of hoverPositions.keys()) {
      if (!numericSources.has(viewId)) forgetPosition(viewId)
    }
    for (const viewId of lastHoverSamplesByViewId.keys()) {
      if (!numericSources.has(viewId)) clearReadout(viewId)
    }
  }

  function cleanupHover(): void {
    for (const viewId of hoverPositions.keys()) forgetPosition(viewId)
    inFlight.clear()
    numericSources.clear()
    lastHoverSamplesByViewId.clear()
  }

  function getLastHoverSample(viewId: string | null | undefined): HoverCornerSample | null {
    return viewId ? lastHoverSamplesByViewId.get(viewId) ?? null : null
  }

  function clearHoverSample(viewId: string): void {
    numericSources.delete(viewId)
    forgetPosition(viewId)
    lastHoverSamplesByViewId.delete(viewId)
  }

  return {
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
  }
}
