import { inject, provide, shallowReactive, watch, type InjectionKey, type Ref } from 'vue'
import type { OrientationInfo, Render3DMode, VolumeBlendMode } from '../../../types/viewer'

export interface VolumePresentation {
  viewId: string
  viewportKey: string
  orientation: OrientationInfo
  readonly render3dMode?: Render3DMode | null
  readonly blendMode?: VolumeBlendMode | null
  readonly volumePreset?: string | null
  readonly surfacePreset?: string | null
}

const presentations: InjectionKey<Map<string, VolumePresentation>> = Symbol('volumePresentation')
const pane = (viewId: string, viewport: string) => JSON.stringify([viewId, viewport])

// A received image may still be decoding. Toolbars read the pose published
// by the corresponding viewport only after its image buffer has switched.
export function provideVolumePresentation() {
  const painted = shallowReactive(new Map<string, VolumePresentation>())
  provide(presentations, painted)
  const frame = (viewId: string, viewport: string) => painted.get(pane(viewId, viewport)) ?? null
  const quaternion = (viewId: string, viewport: string) => frame(viewId, viewport)?.orientation.volumeQuaternion ?? null
  return Object.assign(quaternion, { frame })
}

export function useVolumePresentation(displayed: Ref<VolumePresentation | null>) {
  const painted = inject(presentations, null)
  if (!painted) return
  watch(displayed, (current, _, onCleanup) => {
    if (!current?.viewId) return
    const key = pane(current.viewId, current.viewportKey)
    painted.set(key, current)
    onCleanup(() => {
      // A replacement component may already own this pane after a layout change.
      if (painted.get(key) === current) painted.delete(key)
    })
  }, { immediate: true })
}
