<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useUiLocale } from './composables/ui/useUiLocale'

const { locale } = useUiLocale()
const waiting = ref(false)
const timer = setTimeout(() => { waiting.value = true }, 200)
onBeforeUnmount(() => clearTimeout(timer))
defineProps<{ state: string, viewport: boolean, mobile?: boolean }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <section v-if="state !== 'loading' || waiting" class="pane-status" :class="{ 'pane-status--view': viewport }" role="status">
    <div>
      <template v-if="state === 'loading'">
        {{ locale === 'zh-CN' ? '正在加载组件…' : 'Loading viewer tools…' }}
      </template>
      <template v-else-if="state === 'failed'">
        {{ locale === 'zh-CN' ? '组件未能加载，请检查网络。' : 'Could not load this tool. Check your connection.' }}
        <button type="button" :data-testid="mobile ? 'mobile-pane-retry' : 'workspace-view-retry'" @click="$emit('retry')">
          {{ locale === 'zh-CN' ? '重试' : 'Retry' }}
        </button>
      </template>
      <template v-else-if="state === 'exhausted'">
        {{ locale === 'zh-CN' ? '重试后仍无法加载。请保留本页，检查网络或站点版本。'
          : 'Still unavailable. Keep this page open and check the connection or site version.' }}
      </template>
    </div>
  </section>
</template>

<style scoped>
.pane-status {
  display: flex;
  color: var(--theme-text-primary);
  padding: 12px min(12px, 8%);
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-wrap: anywhere;
  text-align: center;
  font-size: 14px;
  line-height: 1.5;
}
.pane-status--view {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  touch-action: pan-y;
}
.pane-status > div {
  min-width: 0;
  width: min(100%, 25em);
  margin: auto;
}
.pane-status button {
  display: block;
  width: min(100%, 96px);
  min-height: 44px;
  margin: 8px auto 0;
  color: var(--theme-accent);
  border: 1px solid currentColor;
  border-radius: 8px;
  touch-action: manipulation;
}
</style>
