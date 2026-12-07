<script setup lang="ts">
import { inject, ref, watch } from 'vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { ByteCache, compositeMasks, type MaskFrame } from '../../../rendering/segmentation/maskFrames'
import type { Affine2 } from '../../../rendering/slice/geometry'

const props = defineProps<{ frame: MaskFrame | null; masks: { id: string; revision: number; visible: boolean; color: string }[];
  matrix: Affine2 | null; width: number; height: number; mode: 'fill' | 'outline'; opacity: number; baseRenderer?: string }>()
const canvas = ref<HTMLCanvasElement | null>(null)
const shared = inject(ORGAN_MASKS, null)
const cache = shared?.composites ?? new ByteCache<HTMLCanvasElement>(32 * 1024 * 1024, 6, c => c.width * c.height * 4)
watch(() => [props.frame, props.masks, props.matrix, props.width, props.height, props.mode, props.opacity, canvas.value], () => {
  const element = canvas.value
  if (!element) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  element.width = Math.max(1, Math.round(props.width * dpr)); element.height = Math.max(1, Math.round(props.height * dpr))
  const ctx = element.getContext('2d')
  if (!ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, element.width, element.height)
  const f = props.frame, m = props.matrix
  if (!f || !m || props.width <= 0 || props.height <= 0) return
  const key = JSON.stringify([f.sourceIdentity, f.sampleId, f.collectionRevision, f.layers.map(l => [l.id, l.revision]), props.masks.map(s => [s.id, s.revision, s.color, s.visible]), props.mode])
  let surface = cache.get(key)
  if (!surface) {
    surface = document.createElement('canvas'); surface.width = f.width; surface.height = f.height
    const pixels = surface.getContext('2d')
    if (!pixels) return
    const data = pixels.createImageData(f.width, f.height)
    data.data.set(compositeMasks(f.width, f.height, f.layers, props.masks, props.mode))
    pixels.putImageData(data, 0, 0); cache.set(key, surface)
  }
  ctx.imageSmoothingEnabled = false
  ctx.globalAlpha = Math.max(0, Math.min(1, props.opacity))
  ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr)
  // Shared matrices address pixel centers; Canvas images start at the outer texel edge.
  ctx.drawImage(surface, -.5, -.5)
}, { flush: 'post' })
</script>

<template>
  <canvas ref="canvas" data-testid="organ-mask-overlay" :data-mask-state="frame && matrix ? 'paired' : 'unconfirmed'"
    :data-frame-id="frame?.frameId ?? ''" :data-source-identity="frame?.sourceIdentity ?? ''"
    :data-geometry-revision="frame?.geometryRevision ?? ''" :data-collection-revision="frame?.collectionRevision ?? ''"
    :data-base-renderer="baseRenderer" aria-hidden="true" class="pointer-events-none absolute inset-0 z-[2] h-full w-full" />
</template>
