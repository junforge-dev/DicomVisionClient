<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { LOCAL_AI_TARGET } from '../../../composables/segmentation/useLocalAi'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import { sourceIdentity } from '../../../rendering/segmentation/maskFrames'
import { saveBinaryFile } from '../../../platform/exporting'
import AppIcon from '../../AppIcon.vue'

const props = defineProps<{ zh: boolean }>()
const t = (cn: string, en: string) => props.zh ? cn : en
const state = inject(ORGAN_MASKS, null)
const target = inject(LOCAL_AI_TARGET, null)
const confirmedSource = computed(() => {
  const c = state?.presentedReviewContext?.value
  return c ? JSON.stringify([sourceIdentity(c.source), c.fingerprint, c.phase, c.phaseKey]) : null
})
const ctBusy = inject(SINGLE_CT_ACTIVITY, null)
const input = ref<HTMLInputElement | null>(null)
const working = ref(false)
const canOpen = computed(() => !!state?.canImportMaskArchive?.value && !ctBusy?.value && !working.value)
const canSave = computed(() => !!state?.canExportMaskArchive?.value && !ctBusy?.value && !working.value)
let pending: ((file: Blob) => Promise<number>) | null = null
let epoch = 0
const count = ref(0)
const status = ref<'saving' | 'saved' | 'saveFailed' | 'reading' | 'appended' | 'invalid' | 'stale' | 'large' | 'quota' | 'busy' | 'mismatch' | 'failed' | null>(null)
const message = computed(() => {
  switch (status.value) {
    case 'saving': return t('正在保存蒙版…', 'Saving masks…')
    case 'saved': return t('蒙版归档已导出。', 'Mask archive exported.')
    case 'saveFailed': return t('未能保存蒙版归档。', 'Could not save the mask archive.')
    case 'reading': return t('正在追加蒙版…', 'Appending masks…')
    case 'appended': return t(`已追加 ${count.value} 个蒙版，未覆盖已有蒙版。`,
      `Appended ${count.value} ${count.value === 1 ? 'mask' : 'masks'}. Existing masks were not overwritten.`)
    case 'invalid': return t('蒙版归档无效。', 'Invalid mask archive.')
    case 'large': return t('蒙版归档过大。', 'Mask archive is too large.')
    case 'mismatch': return t('归档与当前影像或时相不匹配。', 'Archive does not match the current image or phase.')
    case 'stale': return t('当前影像或蒙版已更改，请重新核对。', 'Image or masks changed. Check the current selection.')
    case 'quota': return t('已超出工作区蒙版或历史记录限额。', 'Workspace mask or history limit exceeded.')
    case 'busy': return t('归档服务正忙，请稍后重试。', 'Archive service is busy. Try again later.')
    case 'failed': return t('导入未获确认，请核对当前蒙版。', 'Import was not confirmed. Check the current masks.')
    default: return ''
  }
})
function cancelPicker() {
  pending = null
  if (input.value) input.value.value = ''
}
watch(canOpen, ready => { if (!ready && pending) { cancelPicker(); status.value = 'stale' } }, { flush: 'sync' })
function invalidate() { ++epoch; cancelPicker(); status.value = null; working.value = false }
watch(() => state?.reviewAccessKey?.value, invalidate, { flush: 'sync' })
watch(() => {
  const t = target?.value
  return t && JSON.stringify([t.seriesId, t.fourDSourceSeriesId, t.phaseId])
}, invalidate, { flush: 'sync' })
// A successful append refreshes the same source through an unconfirmed frame.
let lastSource = confirmedSource.value
watch(confirmedSource, source => {
  if (!source) return
  if (lastSource !== source) invalidate()
  lastSource = source
}, { flush: 'sync' })
watch(() => ctBusy?.value, busy => { if (busy) invalidate() }, { flush: 'sync' })
onBeforeUnmount(invalidate)

function archiveError(error: unknown, fallback: 'failed' | 'saveFailed') {
  switch (error instanceof Error && error.message) {
    case 'source-not-current': case 'mask-not-current': case 'collection-revision-conflict': return 'stale'
    case 'mask-archive-source-mismatch': return 'mismatch'
    case 'mask-archive-empty': case 'invalid-mask-archive': case 'mask-archive-invalid': case 'unsupported-archive-encoding': return 'invalid'
    case 'archive-byte-limit': case 'mask-archive-too-large': return 'large'
    case 'mask-count-limit': case 'mask-byte-limit': case 'history-byte-limit': return 'quota'
    case 'mask-archive-busy': case 'local_ai_busy': return 'busy'
    default: return fallback
  }
}

function open() {
  if (!canOpen.value || !input.value || !state) return
  cancelPicker()
  pending = state.beginMaskArchiveImport()
  status.value = pending ? null : 'stale'
  if (pending) input.value.click()
}
async function read(event: Event) {
  const apply = pending, file = (event.currentTarget as HTMLInputElement).files?.[0]
  cancelPicker()
  if (!file || !apply || !canOpen.value) return
  const ticket = epoch
  working.value = true
  status.value = 'reading'
  try {
    // Only inspect the fixed signature here. The server verifies the complete
    // archive, source grid, current phase and active collection before append.
    const legacy = file.size >= 8 && await file.slice(0, 8).text() === 'DVMSK001'
    if (ticket !== epoch) return
    if (legacy && !window.confirm(t(
      '旧版蒙版归档缺少患者归属信息。请核对原检查与当前患者，确认后继续追加。',
      'This older mask archive cannot verify patient identity. Check the original study and current patient. Append masks?'
    ))) {
      status.value = null
      return
    }
    if (ticket !== epoch) return
    const appended = await apply(file)
    if (ticket === epoch) { count.value = appended; status.value = 'appended' }
  } catch (error) {
    if (ticket === epoch) status.value = archiveError(error, 'failed')
  } finally { if (ticket === epoch) working.value = false }
}
async function save() {
  if (!state || !canSave.value) return
  cancelPicker()
  const ticket = epoch
  working.value = true
  status.value = 'saving'
  try {
    const data = await state.exportMaskArchive()
    if (ticket !== epoch) return
    await saveBinaryFile({ data, fileName: 'organ-masks.dvmask', mimeType: 'application/octet-stream',
      preference: { locationMode: 'default' } })
    if (ticket === epoch) status.value = 'saved'
  } catch (error) {
    if (ticket === epoch) status.value = archiveError(error, 'saveFailed')
  } finally { if (ticket === epoch) working.value = false }
}
</script>

<template>
  <div class="archive-actions">
    <button type="button" data-testid="mask-archive-save" :disabled="!canSave" @click="save">
      <AppIcon name="save" :size="16" />{{ t('保存蒙版归档', 'Save mask archive') }}
    </button>
    <button type="button" data-testid="mask-archive-open" :disabled="!canOpen" @click="open">
      <AppIcon name="import" :size="16" />{{ t('从归档追加蒙版', 'Append masks from archive') }}
    </button>
    <input ref="input" data-testid="mask-archive-input" type="file" hidden accept=".dvmask" @cancel="cancelPicker" @change="read">
    <p v-if="message && confirmedSource" role="status">{{ message }}</p>
  </div>
</template>

<style scoped>
.archive-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
button { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; max-width: 100%; padding: 4px 8px;
  color: inherit; background: var(--theme-surface-card); border: 1px solid var(--theme-border-strong); border-radius: 4px; }
button:enabled { cursor: pointer; }
button:disabled { opacity: .55; }
button:focus-visible { outline: 2px solid currentColor; }
p { flex-basis: 100%; margin: 0; font-size: 12px; overflow-wrap: anywhere; }
@media (pointer: coarse) { button { min-height: 44px; } }
</style>
