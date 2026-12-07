<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../AppIcon.vue'

const props = defineProps<{ blob: Blob; zh: boolean }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const image = ref<HTMLImageElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const source = ref('')
const dimensions = ref<{ width: number; height: number } | null>(null)
const failed = ref(false)
const settled = ref(false)
let opener: HTMLElement | null = null

watch(() => props.blob, async (blob, _, onCleanup) => {
  let current = true
  let url: string | undefined
  onCleanup(() => {
    current = false
    if (url) URL.revokeObjectURL(url)
  })
  dimensions.value = null
  failed.value = false
  settled.value = false
  source.value = ''
  try {
    url = URL.createObjectURL(blob)
    source.value = url
    await nextTick()
    if (!current) return
    const element = image.value
    if (!element) throw new Error('Preview image unavailable')
    await element.decode()
    if (!current) return
    const { naturalWidth: width, naturalHeight: height } = element
    if (width > 0 && height > 0) dimensions.value = { width, height }
    else failed.value = true
  } catch {
    if (current) failed.value = true
  }
}, { immediate: true, flush: 'sync' })

function confirm() {
  if (!dimensions.value || settled.value) return
  settled.value = true
  emit('confirm')
}
function cancel() {
  if (settled.value) return
  settled.value = true
  emit('cancel')
}
onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialog.value?.showModal()
  cancelButton.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  dialog.value?.close()
  if (opener?.isConnected && (document.activeElement === document.body || dialog.value?.contains(document.activeElement))) {
    opener.focus({ preventScroll: true })
  }
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="png-preview" data-testid="png-preview-dialog"
      :aria-label="zh ? 'PNG 预览' : 'PNG preview'" @cancel.prevent="cancel" @keydown.stop @keydown.esc.prevent="cancel">
      <header>
        <h2>{{ zh ? 'PNG 预览' : 'PNG preview' }}</h2>
        <span v-if="dimensions" data-testid="png-preview-dimensions">{{ dimensions.width }} × {{ dimensions.height }} px</span>
      </header>
      <div class="image-area">
        <img v-if="source" :key="source" ref="image" :src="source" data-testid="png-preview-image"
          :alt="zh ? '待保存的 PNG 图像' : 'PNG image to be saved'" :class="{ pending: !dimensions }" />
        <p v-if="failed" role="alert">{{ zh ? '无法显示 PNG 预览。请取消后重试。' : 'Could not display the PNG preview. Cancel and try again.' }}</p>
        <p v-else-if="!dimensions" role="status">{{ zh ? '正在加载预览…' : 'Loading preview…' }}</p>
      </div>
      <footer>
        <button ref="cancelButton" type="button" autofocus class="theme-button-secondary" data-testid="png-preview-cancel"
          @click="cancel">{{ zh ? '取消' : 'Cancel' }}</button>
        <button type="button" class="theme-button-primary" data-testid="png-preview-confirm" :disabled="!dimensions || settled" @click="confirm">
          <AppIcon name="export" :size="16" aria-hidden="true" /> {{ zh ? '保存 PNG' : 'Save PNG' }}
        </button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.png-preview {
  margin: auto; padding: 0; width: min(840px, calc(100% - 24px)); height: min(700px, calc(100dvh - 24px));
  max-height: calc(100dvh - 24px); border: 1px solid var(--theme-border-strong); border-radius: 8px;
  background: var(--theme-surface-panel-strong-solid); color: var(--theme-text-primary);
}
.png-preview[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
.png-preview::backdrop { background: var(--theme-overlay-backdrop, #000a); }
header, footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 16px; }
header { justify-content: space-between; }
h2 { margin: 0; font-size: 1rem; font-weight: 600; }
header span { color: var(--theme-text-secondary); font-size: .8rem; font-variant-numeric: tabular-nums; }
.image-area { display: grid; place-items: center; min-height: 0; overflow: hidden; background: #101010; }
.image-area > * { grid-area: 1 / 1; }
img { display: block; width: 100%; height: 100%; min-height: 0; object-fit: contain; }
img.pending { visibility: hidden; }
p { margin: 0; padding: 16px; color: #eee; text-align: center; }
footer { justify-content: flex-end; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 4px 14px; border-radius: 6px; }
button:disabled { opacity: .5; cursor: not-allowed; }
</style>
