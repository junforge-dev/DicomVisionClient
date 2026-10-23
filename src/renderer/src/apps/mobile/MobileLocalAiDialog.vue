<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import LocalAiDialog from '../../components/workspace/segmentation/LocalAiDialog.vue'
import { LOCAL_AI_TARGET } from '../../composables/segmentation/useLocalAi'
import { ORGAN_MASKS } from '../../composables/segmentation/useOrganMasks'

const props = defineProps<{ isOpen: boolean; editing: boolean }>()
const emit = defineEmits<{ close: [] }>()
// The shell provides workspace state; consume it in this child, not in the provider itself.
const displayTarget = inject(LOCAL_AI_TARGET, ref(null))
const organMasks = inject(ORGAN_MASKS, null)
const target = computed(() => displayTarget.value
  ? { ...displayTarget.value, editing: displayTarget.value.editing || props.editing }
  : null)
</script>

<template>
  <LocalAiDialog :is-open="isOpen" :target="target" @close="emit('close')" @applied="organMasks?.refresh()" />
</template>
