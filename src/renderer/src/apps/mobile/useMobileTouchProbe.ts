import { onBeforeUnmount, onMounted, ref, watch, type ComputedRef } from 'vue'
import type { HoverViewportChange } from '../../composables/workspace/hover/useViewerWorkspaceHover'
import { getPresentedProbeFrame, getPresentedProbePoint } from '../../rendering/presentedExportFrame'
import { subscribeSlices, subscribeStackNavigation } from '../../rendering/slice/runtime'

interface ProbeOptions {
  enabled: ComputedRef<boolean>
  viewport: ComputedRef<string>
  viewId: ComputedRef<string | undefined>
  read: (payload: HoverViewportChange) => void
}

export function useMobileTouchProbe({ enabled, viewport, viewId, read }: ProbeOptions) {
  const reading = ref<string | null>(null)
  const marker = ref<{ left: string; top: string } | null>(null)
  let contact: number | undefined
  let ticket = 0
  let pending: string | undefined

  function clearSample() {
    ticket++
    if (pending && pending === viewId.value) {
      read({ viewportKey: viewport.value, x: null, y: null, probe: null })
    }
    pending = undefined
    reading.value = null
    marker.value = null
  }

  function invalidate() {
    clearSample()
    contact = undefined
  }

  function sample(event: PointerEvent) {
    const id = viewId.value
    const key = viewport.value
    const current = ++ticket
    const { clientX, clientY } = event
    const surface = event.currentTarget
    const point = id && getPresentedProbePoint(id, key, clientX, clientY)
    reading.value = null
    marker.value = null
    if (!id || !point || !(surface instanceof HTMLElement)) {
      clearSample()
      reading.value = ''
      return
    }
    const { frame: { mode, frameId, dataVersion }, x, y } = point
    pending = mode === 'remote' ? id : undefined
    read({
      viewportKey: key, x, y,
      probe: {
        viewId: id, frameId, dataVersion, numeric: mode === 'numeric',
        accept(reply) {
          if (current !== ticket || !enabled.value || id !== viewId.value || key !== viewport.value) return
          pending = undefined
          const now = getPresentedProbePoint(id, key, clientX, clientY)
          if (!now || now.frame.frameId !== frameId || now.frame.dataVersion !== dataVersion ||
            now.frame.mode !== mode || now.x !== x || now.y !== y) return
          reading.value = reply?.viewId === id && !reply.stale && reply.col > 0 && reply.row > 0 &&
            Number.isFinite(reply.pixelValue) && (mode === 'numeric' ||
              (reply.frameId === frameId && reply.dataVersion === dataVersion))
            ? reply.displayText?.trim().replace(/\s+/g, ' ') || '' : ''
          // Indicate the accepted contact in the viewer, outside all image and
          // annotation canvases. Never pin a pending or unavailable sample.
          if (reading.value) {
            const bounds = surface.getBoundingClientRect()
            marker.value = { left: `${clientX - bounds.left}px`, top: `${clientY - bounds.top}px` }
          }
        }
      }
    })
  }

  function down(event: PointerEvent) {
    if (!enabled.value) return
    invalidate()
    const target = event.target
    if (!event.isPrimary || event.button !== 0 || !(target instanceof Element) ||
      target.closest('button, input, a, [role="button"], [data-measurement-label]') ||
      target.closest<HTMLElement>('.viewer-viewport')?.dataset.viewportKey !== viewport.value) return
    contact = event.pointerId
    sample(event)
  }

  function move(event: PointerEvent) {
    if (enabled.value && event.pointerId === contact) sample(event)
  }

  function up(event: PointerEvent) {
    // Keep a tap readable after lift. No further moves from this contact
    // can start a read after cancellation, a second finger, or a new frame.
    if (event.pointerId === contact) contact = undefined
  }

  watch(enabled, (active, _, cleanup) => {
    if (!active) return
    // Numeric pan, zoom and rotation can reuse a frame ID. Navigation can
    // change the target without publishing any replacement pixels yet.
    const changed = (id: string) => { if (id === viewId.value) invalidate() }
    cleanup(subscribeStackNavigation(changed))
    cleanup(subscribeSlices(view => changed(view.frame.header.viewId), 'display'))
  }, { flush: 'sync', immediate: true })
  watch([enabled, viewport, viewId, () => {
    if (!enabled.value || !viewId.value) return ''
    const frame = getPresentedProbeFrame(viewId.value, viewport.value)
    return frame && JSON.stringify([frame.mode, frame.frameId, frame.dataVersion])
  }], invalidate, { flush: 'sync' })

  const events = ['resize', 'orientationchange', 'pagehide', 'blur']
  onMounted(() => {
    for (const event of events) window.addEventListener(event, invalidate)
    document.addEventListener('visibilitychange', invalidate)
  })
  onBeforeUnmount(() => {
    invalidate()
    for (const event of events) window.removeEventListener(event, invalidate)
    document.removeEventListener('visibilitychange', invalidate)
  })

  return { reading, marker, down, move, up, invalidate }
}
