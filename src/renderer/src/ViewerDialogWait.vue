<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useId, useTemplateRef } from 'vue'
import AppIcon from './components/AppIcon.vue'
import { useUiLocale } from './composables/ui/useUiLocale'

const { locale } = useUiLocale()
const isZh = computed(() => locale.value === 'zh-CN')
const props = defineProps<{ state: string, title?: string, mobile?: boolean }>()
const prefix = computed(() => props.mobile ? 'mobile-dialog' : 'workspace-dialog')
const titleId = useId()
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
defineEmits<{ back: [], retry: [] }>()

onMounted(() => {
  const modal = dialog.value
  if (!modal || modal.open) return
  if (modal.showModal) modal.showModal()
  else modal.open = true
})
onBeforeUnmount(() => dialog.value?.close?.())
</script>

<template>
  <dialog ref="dialog" class="viewer-wait" :aria-labelledby="titleId"
    :data-testid="prefix + '-wait'" @keydown.stop @cancel.prevent="$emit('back')">
    <strong :id="titleId" role="status">
      <template v-if="state === 'loading' || state === 'idle'">
        <AppIcon name="loading" :size="18" class="wait-icon" aria-hidden="true" />
        {{ isZh ? `正在打开${title || '面板'}…` : `Opening ${title || 'panel'}…` }}
      </template>
      <template v-else>{{ isZh ? '面板加载失败' : 'Could not load this panel' }}</template>
    </strong>
    <p v-if="state === 'exhausted'">
      {{ isZh ? '已达到重试上限。请保留本页，检查网络或站点版本。'
        : 'Retry limit reached. Keep this page open and check the connection or site version.' }}
    </p>
    <div class="actions">
      <button type="button" autofocus :data-testid="prefix + '-cancel'" @click="$emit('back')">
        {{ isZh ? '返回' : 'Back' }}
      </button>
      <button v-if="state === 'failed'" type="button" class="retry"
        :data-testid="prefix + '-retry'" @click="$emit('retry')">
        {{ isZh ? '重试' : 'Retry' }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
.viewer-wait {
  position: fixed;
  inset: 0;
  width: min(420px, 100% - 2 * max(12px, env(safe-area-inset-left), env(safe-area-inset-right)));
  max-height: calc(100% - 2 * max(10px, env(safe-area-inset-top), env(safe-area-inset-bottom)));
  margin: auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--theme-surface-panel-solid);
  color: var(--theme-text-primary);
  border: 1px solid var(--theme-border-strong);
  border-radius: 10px;
  padding: 14px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.42);
  font-size: 14px;
  line-height: 1.5;
}
.viewer-wait::backdrop { background: rgba(0, 0, 0, 0.42); }
strong, .actions { display: flex; gap: 10px; align-items: center; }
p, .actions { margin-top: 14px; }
button {
  flex: 1;
  min-height: 44px;
  border: 1px solid var(--theme-border-soft);
  border-radius: 8px;
  background: var(--theme-surface-card);
  color: var(--theme-text-primary);
  font-weight: 700;
  touch-action: manipulation;
}
button:focus-visible { outline: 2px solid var(--theme-accent); outline-offset: 2px; }
.retry {
  border-color: color-mix(in srgb, var(--theme-accent) 58%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
}
@media (prefers-reduced-motion: no-preference) {
  .wait-icon { animation: spin 0.9s linear infinite; }
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
