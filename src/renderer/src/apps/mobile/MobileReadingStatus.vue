<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import AppIcon from '../../components/AppIcon.vue'

interface Notice {
  id: number
  message: string
  tone: string
}

const props = defineProps<{
  zh: boolean
  notice: Notice | null
  modality?: string
  inSheet?: boolean
  tool?: string
  phaseMessage?: string
}>()
const emit = defineEmits<{ dismiss: [] }>()
const full = useTemplateRef<HTMLDialogElement>('full')
const opened = ref<Notice | null>(null)

function readMessage(): void {
  const current = props.notice
  if (!current || !full.value) return
  // The source toast may expire before the reader finishes. Keep only its
  // public message. Never forward paths, diagnostic details or export inputs.
  opened.value = { id: current.id, message: current.message, tone: current.tone }
  full.value.showModal()
}

function finishReading(): void {
  if (opened.value && opened.value.id === props.notice?.id) emit('dismiss')
  opened.value = null
}
</script>

<template>
  <div v-if="!inSheet || notice || opened" class="reading-status">
    <div v-if="notice" :key="'message-' + notice.id" class="mobile-shell__toast" :data-tone="notice.tone">
      <button type="button" class="notice-text" aria-haspopup="dialog" @click="readMessage">
        <span role="status" aria-live="polite">{{ notice.message }}</span>
        <AppIcon name="chevron-right" :size="14" />
      </button>
      <button type="button" class="mobile-shell__toast-close"
        :aria-label="zh ? '关闭提示' : 'Dismiss message'" @click="emit('dismiss')">
        <AppIcon :name="inSheet ? 'check' : 'close'" :size="15" />
      </button>
    </div>
    <slot v-else-if="!inSheet && !phaseMessage && $slots.probe" name="probe" />
    <div v-else-if="!inSheet" class="tool-state">
      <strong v-if="modality">{{ modality }}</strong>
      <span v-if="phaseMessage" role="status" data-testid="mobile-phase-message">{{ phaseMessage }}</span>
      <span v-else-if="tool">{{ zh ? '当前工具' : 'Tool' }} · {{ tool }}</span>
    </div>
    <dialog ref="full" :aria-label="zh ? '阅片提示' : 'Viewer message'" @close="finishReading">
      <p>{{ opened?.message }}</p>
      <button type="button" autofocus @click="full?.close()">{{ zh ? '关闭' : 'Close' }}</button>
    </dialog>
  </div>
</template>

<style scoped>
.reading-status {
  height: 28px;
  min-width: 0;
  color: var(--theme-text-secondary);
  font-size: 12px;
}

.tool-state,
.mobile-shell__toast,
button {
  display: flex;
  align-items: center;
  height: 100%;
  gap: 6px;
  min-width: 0;
}

.tool-state {
  padding-inline: 6px;
  justify-content: space-between;
}

.tool-state > *,
.notice-text span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__toast {
  background: color-mix(in srgb, var(--theme-accent) 10%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  border-radius: 5px;
}

.mobile-shell__toast:is([data-tone='error'], [data-tone='warning']) {
  box-shadow: inset 3px 0 var(--theme-accent-warm);
  background: color-mix(in srgb, var(--theme-accent-warm) 12%, var(--theme-surface-card));
}

button {
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  font: inherit;
  color: inherit;
}

.notice-text {
  flex: 1;
  font-size: 13px;
  justify-content: space-between;
}

.mobile-shell__toast-close {
  flex: none;
  width: 38px;
  justify-content: center;
  border-inline-start: 1px solid var(--theme-border-strong);
}

dialog {
  margin: auto;
  max-width: min(85vw, 26rem);
  padding: 14px;
  border-radius: 10px;
  color: var(--theme-text-primary);
  background: var(--theme-surface-panel-solid);
  border: 1px solid var(--theme-border-strong);
}

dialog::backdrop { background: rgb(0 0 0 / 55%); }

dialog p {
  max-height: 45dvh;
  overflow-y: auto;
  overflow-wrap: anywhere;
  margin: 0 0 12px;
  white-space: pre-wrap;
  font-size: 15px;
  line-height: 1.5;
}

dialog button {
  justify-content: center;
  width: 100%;
  height: 44px;
  font-size: 15px;
  background: var(--theme-surface-card);
}
</style>
