<script setup lang="ts">
import type { PacsDicomwebProfile } from '../../../composables/ui/useUiPreferences'

defineProps<{ profile: PacsDicomwebProfile; isZh: boolean }>()
const emit = defineEmits<{ update: [patch: Partial<PacsDicomwebProfile>] }>()
</script>

<template>
  <label v-if="profile.username.trim() && !profile.password" class="pacs-empty-password">
    <input
      type="checkbox"
      autocomplete="off"
      :checked="profile.allowEmptyPassword === true"
      @change="emit('update', { allowEmptyPassword: ($event.target as HTMLInputElement).checked })"
    />
    <span>{{ isZh ? '此账号使用空密码（仅本次会话）' : 'Use an empty password for this account (this session only)' }}</span>
  </label>
</template>

<style scoped>
.pacs-empty-password {
  display: flex;
  align-items: center;
  grid-column: 1 / -1;
  min-height: 40px;
  gap: 10px;
  color: var(--theme-text-primary);
  font-size: 13px;
  line-height: 1.5;
  cursor: pointer;
}
.pacs-empty-password input {
  flex: none;
  width: 18px;
  height: 18px;
  accent-color: var(--theme-accent);
  appearance: auto;
}
</style>
