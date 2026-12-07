<script setup lang="ts">
import { inject, onMounted, onBeforeUnmount } from 'vue'
import { AIR_PLACEMENT } from '../../../composables/qa/airPlacement'
import type { QaWaterAnalysis } from '../../../types/viewer'
import { invertDisplay, project2, type Affine2 } from '../../../rendering/slice/geometry'

const props = defineProps<{ analysis: QaWaterAnalysis; matrix: Affine2 | null; frame: {left:number; top:number; width:number; height:number} }>()
const editor = inject(AIR_PLACEMENT)!
function select(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const x = e.clientX - rect.left, y = e.clientY - rect.top
  const { frame, matrix, analysis } = props
  if (!analysis.source) return
  if (analysis.source.startsWith('slice:')) {
    if (matrix) void editor.place(analysis.source, project2(invertDisplay(matrix), [x,y]))
  } else if (analysis.sample?.normalizedToPixel && frame.width && frame.height) {
    void editor.place(analysis.source, project2(analysis.sample.normalizedToPixel,
      [(x-frame.left)/frame.width, (y-frame.top)/frame.height]))
  }
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); editor.cancel() }
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>
<template>
  <div data-testid="air-placement-layer" class="absolute inset-0 z-30 cursor-crosshair touch-none"
    @pointerdown.stop @pointerup.stop @click.stop="select" @dblclick.stop @wheel.stop.prevent />
</template>
