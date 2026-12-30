<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { MprLocatorRequest } from '@shared/generated/backendApi'
import type { MprSegmentationConfig, ViewerTabItem } from '../../../types/viewer'
import { renderedFrameIdentity } from '../../../composables/workspace/views/renderedImageUrlRegistry'
import { getBackendOrigin, onApiBaseURLChange } from '../../../services/apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, pinWorkspaceRequest } from '../../../services/workspaceIdentity'

const props = defineProps<{
  tab: ViewerTabItem
  source: string
  config: MprSegmentationConfig | null
  zh: boolean
}>()

const available = ref(true)
const visible = ref(true)
const png = ref('')
const status = ref<'loading' | 'ready' | 'empty' | 'unavailable'>('loading')

const active = computed(() => {
  const c = props.config
  return !!(props.tab.viewType === 'MPR' && c?.enabled &&
    (c.thresholdRegions.some(v => v.enabled) || c.voiSpheres.some(v => v.enabled) || c.voiSphere?.enabled))
})
const clipped = computed(() => {
  const volume = props.tab.volumeRenderOptions
  return !!(volume?.removeBed || volume?.clip?.points.length)
})
const binding = computed<MprLocatorRequest | null>(() => {
  const { viewId, viewportViewIds, mprRevision, mprSegmentationConfig } = props.tab
  const mprViewId = viewportViewIds?.['mpr-ax']
  const config = props.config
  if (!config || props.tab.pendingMprPetUnit ||
    props.tab.mprSegmentationPreviewRevision === config.clientRevision) return null
  const clientRevision = config.clientRevision
  if (!available.value || !visible.value || !active.value || clipped.value || !viewId || !mprViewId ||
    !props.source || props.source !== props.tab.imageSrc ||
    clientRevision == null || clientRevision !== mprSegmentationConfig?.clientRevision ||
    mprRevision == null || !Number.isInteger(mprRevision)) return null
  const frame = renderedFrameIdentity(props.source, viewId)
  if (frame?.mode !== 'remote' || !frame.frameId || !frame.dataVersion || !frame.volumeClipToken) return null
  // The panel updates style locally, without touching the statistics
  // revision. Echo the enabled IDs and colours, never labels or samples.
  const spheres = config.voiSpheres.length ? config.voiSpheres : (config.voiSphere ? [config.voiSphere] : [])
  // A local handle drag has no new revision until pointer release.
  // Null statistics identify geometry that the server hasn't sampled yet.
  if (config.thresholdRegions.some(r => r.enabled && (!r.stats || r.stats.status === 'error')) ||
    spheres.some(r => r.enabled && !r.stats)) return null
  const palette = [
    ...config.thresholdRegions.filter(r => r.enabled).map(({id, color}) => ({ kind: 'box' as const, id, color })),
    ...spheres.filter(r => r.enabled).map(({id, color}) => ({ kind: 'sphere' as const, id, color }))
  ]
  return {
    palette, opacity: config.opacity ?? null,
    viewId, mprViewId, clientRevision, expectedMprRevision: mprRevision,
    dataVersion: frame.dataVersion, frameId: frame.frameId, volumeClipToken: frame.volumeClipToken
  }
})

function matches(key: MprLocatorRequest, echo: MprLocatorRequest): boolean {
  const { palette, ...identity } = key
  return Object.keys(identity).every(k => echo[k as keyof MprLocatorRequest] === identity[k as keyof typeof identity])
    && Array.isArray(echo.palette) && echo.palette.length === palette?.length
    && palette.every(({kind, id, color}, i) => {
      const received = echo.palette?.[i]
      return received?.kind === kind && received.id === id && received.color === color
    })
}

// A camera can have the same logical frame ID at a different physical fit.
// Match its capture token and all selection revisions, even after an A-B-A switch.
const invalidated = () => { available.value = false }
const unbindWorkspace = onWorkspaceIdRotation(invalidated)
const unbindServer = onApiBaseURLChange(invalidated)
onBeforeUnmount(() => { unbindWorkspace(); unbindServer() })

watch(() => JSON.stringify(binding.value), (_, __, cleanup) => {
  png.value = ''
  status.value = 'loading'
  const key = binding.value
  if (!key) return
  const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
  const controller = new AbortController()
  const current = () => !controller.signal.aborted &&
    owner.origin === getBackendOrigin() && owner.workspace === getWorkspaceId() &&
    JSON.stringify(binding.value) === JSON.stringify(key)
  const timer = setTimeout(async () => {
    try {
      const { postApi } = await import('../../../services/typedApi')
      if (!current()) return
      const result = await postApi('ProjectMprLocatorApiV1ViewMprLocatorPost', key,
        pinWorkspaceRequest(owner, controller.signal))
      if (!current()) return
      if (!matches(key, result)
        || typeof result.png !== 'string' || (result.png && !result.png.startsWith('iVBORw0KGgo'))) {
        status.value = 'unavailable'
        return
      }
      png.value = result.png
      status.value = result.png ? 'ready' : 'empty'
    } catch {
      if (current()) status.value = 'unavailable'
    }
  }, 90)
  cleanup(() => { clearTimeout(timer); controller.abort() })
}, { immediate: true, flush: 'sync' })

const caption = computed(() => {
  const zh = props.zh
  if (!visible.value) return zh ? '显示投影' : 'Show projection'
  if (clipped.value) return zh ? '裁剪中 · 投影关闭' : 'Projection off after cropping'
  if (props.tab.pendingMprPetUnit) return zh ? '等待单位更新' : 'Updating units'
  if (props.tab.mprSegmentationPreviewRevision === props.config?.clientRevision)
    return zh ? '调整后更新投影' : 'Updates after edit'
  if (props.config?.thresholdRegions.some(item => item.enabled && item.stats?.status === 'error'))
    return zh ? '统计失败 · 投影关闭' : 'Metrics unavailable'
  if (status.value === 'empty') return zh ? '无投影点' : 'No points in view'
  if (status.value === 'unavailable') return zh ? '投影不可用' : 'Projection unavailable'
  if (!binding.value || status.value === 'loading') return zh ? '等待投影' : 'Waiting for frame'
  return zh ? '穿透投影' : 'All depths'
})

function fail(): void {
  png.value = ''
  status.value = 'unavailable'
}
</script>

<template>
  <template v-if="active && available">
    <img v-if="png && binding" :key="source" data-mpr-locator alt="" draggable="false"
      class="pointer-events-none absolute inset-0 z-[2] block h-full w-full select-none object-contain object-center"
      :src="'data:image/png;base64,' + png" @error="fail" />
    <button type="button" data-mpr-locator-toggle :aria-pressed="visible"
      class="absolute bottom-8 left-1/2 z-[4] max-w-[72%] -translate-x-1/2 truncate rounded border border-white/25 bg-black/80 px-2 py-1 text-xs text-white hover:border-white focus-visible:outline"
      :title="zh ? '显示所有深度的选中体素中心。仅供定位，3D 图像导出不含此层。裁剪或去床时暂停。'
        : 'Selected voxel centres at all depths. Display only, excluded from 3D image export. Paused for cropping and table removal.'"
      @pointerdown.stop @mousedown.stop @dblclick.stop @click.stop="visible = !visible">
      {{ caption }}
    </button>
  </template>
</template>
