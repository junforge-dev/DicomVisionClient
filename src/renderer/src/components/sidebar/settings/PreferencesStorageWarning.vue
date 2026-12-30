<script setup lang="ts">
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'

const props = defineProps<{ mobileIssue?: 'read' | 'write' | null }>()
const emit = defineEmits<{ retryMobile: [] }>()
const { locale, preferenceStorageIssue, retryPreferenceSave, pendingPacsMigration } = useUiPreferences()

function retry(): void {
  if (preferenceStorageIssue.value === 'write') void retryPreferenceSave()
  if (props.mobileIssue === 'write') emit('retryMobile')
}
</script>

<template>
  <div v-if="preferenceStorageIssue || mobileIssue" role="alert" class="settings-storage-warning">
    <span v-if="preferenceStorageIssue === 'read' || mobileIssue === 'read'">
      {{ locale === 'zh-CN'
        ? '无法读取已保存的设置。为保护原配置，本次修改仅在当前窗口生效。请检查存储后重新打开。'
        : 'Saved settings could not be read. Changes apply only to this window. Check storage and reopen to protect the original settings.' }}
    </span>
    <template v-if="preferenceStorageIssue === 'write' || mobileIssue === 'write'">
      <span>{{ locale === 'zh-CN' ? '设置未保存。关闭或刷新后将丢失本次修改。' : 'Settings were not saved. Closing or reloading will discard these changes.' }}</span>
      <span v-if="pendingPacsMigration">{{ locale === 'zh-CN'
        ? '尚未清除旧版设置中的 PACS 凭据，请重试保存。'
        : 'Older PACS credentials may remain in saved settings. Retry saving to remove them.' }}</span>
      <button type="button" class="theme-button-secondary" @click="retry">
        {{ locale === 'zh-CN' ? '重试保存' : 'Retry save' }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.settings-storage-warning {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--theme-border-soft);
  color: var(--theme-text-primary);
  background: color-mix(in srgb, #d97706 15%, var(--theme-surface-panel-solid));
  font-size: 13px;
}
.settings-storage-warning button {
  border-radius: 6px;
  padding: 6px 10px;
  font-weight: 600;
}
</style>
