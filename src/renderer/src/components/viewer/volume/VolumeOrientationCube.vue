<script setup lang="ts">
import { computed } from 'vue'
import type { OrientationInfo } from '../../../types/viewer'
import {
  projectVolumeCube,
  VOLUME_CUBE_PERSPECTIVE,
  type VolumeOrientationFace
} from '../../../composables/workspace/volume/volumeOrientation'

const faceKeys = { A: 'front', P: 'back', L: 'right', R: 'left', S: 'top', I: 'bottom' } as const

const props = defineProps<{
  orientation: OrientationInfo
}>()

const emit = defineEmits<{
  selectFace: [face: VolumeOrientationFace]
}>()

const faces = computed(() => projectVolumeCube(props.orientation.volumeQuaternion))
</script>

<template>
  <div v-if="faces.length" class="viewer-orientation-cube">
    <div class="viewer-orientation-cube__viewport">
      <div class="viewer-orientation-cube__body">
        <button
          v-for="face in faces"
          :key="face.label"
          type="button"
          class="viewer-orientation-cube__face"
          :class="`viewer-orientation-cube__face--${faceKeys[face.label]}`"
          :style="{ transform: `perspective(${VOLUME_CUBE_PERSPECTIVE}px) matrix3d(${face.matrix.join(',')})` }"
          :aria-label="`Set 3D orientation to ${face.label}`"
          @pointerdown.stop
          @click.stop="emit('selectFace', face.label)"
        >
          {{ face.label }}
        </button>
      </div>
    </div>
  </div>
</template>
