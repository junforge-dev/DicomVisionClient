<script setup lang="ts">
import { computed, inject } from 'vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { sourceIdentity, type MaskFrame } from '../../../rendering/segmentation/maskFrames'
import { noduleSection } from '../../../rendering/segmentation/noduleSection'
import { project2, type Affine2 } from '../../../rendering/slice/geometry'
const props = defineProps<{frame:MaskFrame | null; matrix:Affine2 | null; width:number; height:number}>()
const shared = inject(ORGAN_MASKS,null)
const sectionPoints = computed(() => {
  const result = shared?.detection?.value, frame = props.frame, matrix = props.matrix
  if (!result || !shared?.showCandidate.value || !frame || !matrix || frame.sourceIdentity !== sourceIdentity(result.source_key)) return ''
  const candidate = result.candidates[shared.candidateIndex.value]
  return candidate ? noduleSection(candidate.corners_lps_mm, frame.pixelToLps)
    .map(p => project2(matrix,p).join(',')).join(' ') : ''
})
</script>
<template>
  <svg v-if="sectionPoints && width>0 && height>0" :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none"
    class="pointer-events-none absolute inset-0 z-[2] h-full w-full" aria-hidden="true" data-testid="nodule-section">
    <polygon :points="sectionPoints" fill="none" stroke="#ffd363" stroke-width="2" vector-effect="non-scaling-stroke" />
  </svg>
</template>
