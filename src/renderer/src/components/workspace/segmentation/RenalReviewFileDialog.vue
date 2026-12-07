<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, watch } from 'vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import type { ArchivedRenalRun } from '../../../composables/segmentation/useLocalAi'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import AppIcon from '../../AppIcon.vue'

const RenalReviewFiles = defineAsyncComponent(() => import('./RenalReviewFiles.vue'))
const props = defineProps<{runs?:readonly ArchivedRenalRun[];selectedId?:string|null;editing?:boolean}>()
const masks = inject(ORGAN_MASKS, null)
const {locale} = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const title = computed(() => zh.value ? '肾囊肿复核文件' : 'Renal review files')
const context = computed(() => props.editing ? null : masks?.presentedReviewContext?.value ?? null)
const access = computed(() => masks?.reviewAccessKey?.value ?? '')
const binding = computed(() => {
  const c = context.value
  return c && {fingerprint:c.fingerprint,phase:c.phase,phaseKey:c.phaseKey}
})
const scopeKey = computed(() => context.value ? JSON.stringify([access.value,context.value.source,binding.value]) : '')
const contextKey = computed(() => JSON.stringify([access.value,masks?.reviewPresentationVersion?.value,context.value]))
const dialog = ref<HTMLDialogElement|null>(null), open = ref(false), prepared = ref(false)
const available = computed(() => !!binding.value)
let modalVersion = 0
function show() {
  if (!available.value || !dialog.value || dialog.value.open) return
  ++modalVersion
  prepared.value = true
  dialog.value.showModal()
  open.value = true
}
function close() { open.value = false; dialog.value?.close() }
async function locate(point: readonly number[], displayedKey: string) {
  const c = context.value, version = modalVersion
  if (!open.value || !dialog.value?.open || !masks || !c || displayedKey !== contextKey.value) return false
  const located = await masks.locateReviewPoint(c, point)
  if (!located || !dialog.value?.open || version !== modalVersion) return false
  close()
  return true
}
watch(access, () => { if (open.value) close(); prepared.value = false }, {flush:'sync'})
defineExpose({available,show})
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" :aria-label="title" class="renal-file-dialog" @close="open = false">
      <header><strong>{{ title }}</strong>
        <button type="button" :title="zh ? '关闭' : 'Close'" :aria-label="zh ? '关闭' : 'Close'" @click="close">
          <AppIcon name="close" :size="18"/>
        </button>
      </header>
      <RenalReviewFiles v-if="prepared" :binding="binding" :scope-key="scopeKey" :context-key="contextKey"
        :runs="runs ?? []" :selected-id="selectedId ?? null" :open="open"
        :can-locate="masks?.canLocateReviewPoint?.value" :locate="locate"/>
    </dialog>
  </Teleport>
</template>
<style scoped>
.renal-file-dialog { margin:auto; padding:14px; width:min(640px,calc(100% - 24px)); max-height:calc(100dvh - 24px);
  overflow:auto; border:1px solid var(--theme-border-strong); border-radius:8px;
  background:var(--theme-surface-panel-strong-solid); color:var(--theme-text-primary) }
.renal-file-dialog::backdrop { background:#0008 }
header { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px }
button { display:grid; place-items:center; width:36px; height:36px; border:1px solid var(--theme-border-soft);
  border-radius:4px; background:var(--theme-surface-panel); color:inherit; cursor:pointer }
</style>
