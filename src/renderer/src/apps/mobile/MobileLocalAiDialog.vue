<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import LocalAiDialog from '../../components/workspace/segmentation/LocalAiDialog.vue'
import { LOCAL_AI_TARGET } from '../../composables/segmentation/useLocalAi'
import { ORGAN_MASKS } from '../../composables/segmentation/useOrganMasks'

const props = defineProps<{ isOpen: boolean; editing: boolean; batchMode?:boolean }>()
const emit = defineEmits<{ close: []; single: []; nodules: []; files: [] }>()
// The shell provides workspace state; consume it in this child, not in the provider itself.
const displayTarget = inject(LOCAL_AI_TARGET, ref(null))
const organMasks = inject(ORGAN_MASKS, null)
const dialog = ref<InstanceType<typeof LocalAiDialog> | null>(null)
defineExpose({
  reportAvailable: computed(() => dialog.value?.reportAvailable === true),
  exportableRenalRuns: computed(() => dialog.value?.exportableRenalRuns ?? []),
  selectedReportId: computed(() => dialog.value?.selectedReportId ?? null),
  openReport: () => dialog.value?.openReport()
})
const target = computed(() => displayTarget.value
  ? { ...displayTarget.value, editing: displayTarget.value.editing || props.editing }
  : null)
</script>

<template>
  <LocalAiDialog ref="dialog" :is-open="isOpen" :batch-mode="batchMode" :target="target"
    :matches-report-frame="organMasks?.matchesReportFrame"
    @files="emit('files')" @single="emit('single')" @nodules="emit('nodules')" @close="emit('close')" @applied="organMasks?.refresh()" />
</template>
