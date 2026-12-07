<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import type { ArchivedRenalRun, RenalReviewStatus } from '../../../composables/segmentation/useLocalAi'
import { saveBinaryFile } from '../../../platform/exporting'
import { decodeRenalReview, encodeRenalReview, MAX_RENAL_REVIEW_FILE_BYTES,
  type RenalFileBinding, type RenalFileSnapshot } from '../../../rendering/segmentation/renalReviewFile'
import AppIcon from '../../AppIcon.vue'

const props = defineProps<{
  binding: RenalFileBinding | null; contextKey: string; scopeKey: string
  runs: readonly ArchivedRenalRun[]; selectedId: string | null; open: boolean
  locate?: (point: readonly number[], contextKey: string) => Promise<boolean>
  canLocate?: boolean
}>()
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const t = (cn: string, en: string) => zh.value ? cn : en
const input = ref<HTMLInputElement | null>(null)
const imported = shallowRef<RenalFileSnapshot | null>(null)
const visible = computed(() => props.open && !!props.scopeKey && !!props.binding)
const run = computed(() => imported.value?.runs.find(r => r.id === imported.value?.selectedId))
const selectedLesion = computed(() => run.value?.lesions.find(l => l.mask_id === run.value?.selectedLesion))
const volume = computed(() => new Intl.NumberFormat(locale.value, {maximumSignificantDigits:4}))
const bindingKey = computed(() => props.binding && JSON.stringify([
  props.binding.fingerprint, props.binding.phase, props.binding.phaseKey
]))
let importedKey: string | null = null
let importedScope: string | null = null
const messages = {
  reading: ['正在读取复核文件。','Reading review file.'],
  loaded: ['已打开复核文件。','Review file opened.'],
  large: ['复核文件过大。','Review file is too large.'],
  invalid: ['复核文件无效。','Invalid review file.'],
  mismatch: ['文件与当前影像或时相不匹配。','File does not match the current image or phase.'],
  saved: ['已保存复核文件。','Review file saved.'],
  failed: ['未能保存复核文件。','Could not save review file.'],
  locateFailed: ['未能定位文件中的中心。','Could not locate saved center.']
} as const
const status = ref<keyof typeof messages | null>(null)
const locating = ref(false)
let locateEpoch = 0
function invalidateLocate() {
  ++locateEpoch
  locating.value = false
  if (status.value === 'locateFailed') status.value = null
}
// Navigation can temporarily disable another locate without invalidating its own result.
watch([selectedLesion, () => props.locate], invalidateLocate, {flush:'sync'})
let epoch = 0, picker: number | null = null
function invalidate() {
  ++epoch
  invalidateLocate()
  picker = null
  status.value = null
}
function closeFile() {
  invalidate()
  imported.value = null
  importedKey = null
  importedScope = null
}
// An unconfirmed frame hides the document; only a different confirmed source discards it.
watch([() => props.open, () => props.contextKey, () => props.scopeKey, bindingKey], () => {
  if (props.scopeKey && importedScope && (props.scopeKey !== importedScope ||
      (bindingKey.value && bindingKey.value !== importedKey))) closeFile()
  else invalidate()
}, {flush:'sync'})
onBeforeUnmount(invalidate)

async function locateSaved() {
  const lesion = selectedLesion.value
  if (!visible.value || !props.contextKey || !props.canLocate || !props.locate || !lesion || locating.value) return
  const ticket = ++locateEpoch
  locating.value = true
  status.value = null
  let ok = false
  try { ok = await props.locate([...lesion.center_lps_mm], props.contextKey) }
  catch { ok = false }
  if (ticket !== locateEpoch) return
  locating.value = false
  if (!ok) status.value = 'locateFailed'
}

function choose() {
  if (!visible.value || imported.value || !input.value) return
  invalidate()
  picker = epoch
  input.value.value = ''
  input.value.click()
}
async function read(event: Event) {
  const ticket = picker, file = (event.currentTarget as HTMLInputElement).files?.[0]
  picker = null
  if (ticket === null || ticket !== epoch || !visible.value || !props.binding || imported.value || !file) return
  const binding = props.binding
  if (file.size > MAX_RENAL_REVIEW_FILE_BYTES) { status.value = 'large'; return }
  status.value = 'reading'
  try {
    const text = await file.text()
    if (ticket !== epoch) return
    imported.value = decodeRenalReview(text, binding)
    importedKey = bindingKey.value
    importedScope = props.scopeKey
    status.value = 'loaded'
  } catch (error) {
    if (ticket !== epoch) return
    const code = error instanceof Error ? error.message : ''
    status.value = code === 'renal-review-source-mismatch' ? 'mismatch' :
      code === 'renal-review-too-large' ? 'large' : 'invalid'
  }
}
async function save(fromFile: boolean) {
  if (!visible.value || !props.binding) return
  const snapshot = fromFile ? imported.value : {
    runs:props.runs, selectedId:props.runs.find(r => r.id === props.selectedId)?.id ?? props.runs[0]?.id
  }
  if (!snapshot?.runs.length) return
  const ticket = epoch
  try {
    const data = new TextEncoder().encode(encodeRenalReview(snapshot, props.binding))
    if (data.byteLength > MAX_RENAL_REVIEW_FILE_BYTES) { status.value = 'large'; return }
    await saveBinaryFile({data,fileName:'renal-review.json',mimeType:'application/json',preference:{locationMode:'default'}})
    if (ticket === epoch) status.value = 'saved'
  } catch { if (ticket === epoch) status.value = 'failed' }
}
function selectRun(event: Event) {
  const id = (event.currentTarget as HTMLSelectElement).value
  if (imported.value?.runs.some(r => r.id === id)) imported.value = {...imported.value,selectedId:id}
}
function updateRun(change: Partial<Pick<ArchivedRenalRun,'selectedLesion'|'reviews'>>) {
  if (!run.value || !imported.value) return
  imported.value = {...imported.value,runs:imported.value.runs.map(r => r === run.value ? {...r,...change} : r)}
}
const decisions = ['pending','accepted','rejected'] as const
const decisionLabels = computed(() => ({pending:t('待复核','Pending'),accepted:t('已接受','Accepted'),rejected:t('已拒绝','Rejected')}))
function review(id: string, event: Event) {
  const decision = (event.currentTarget as HTMLSelectElement).value as RenalReviewStatus
  if (run.value && decisions.includes(decision)) updateRun({reviews:new Map(run.value.reviews).set(id,decision)})
}
</script>

<template>
  <section v-if="visible" class="renal-files">
    <div class="file-actions">
      <button type="button" data-testid="renal-file-open" :disabled="!!imported" @click="choose">
        <AppIcon name="import" :size="14" /> {{ t('打开复核文件','Open review file') }}
      </button>
      <input ref="input" data-testid="renal-file-input" type="file" hidden accept=".json,application/json" @change="read">
      <button type="button" data-testid="renal-file-save" :disabled="!runs.length" @click="save(false)">
        <AppIcon name="save" :size="14" /> {{ t('保存工作区复核记录','Save workspace review') }}
      </button>
    </div>
    <section v-if="imported" data-testid="renal-file-report">
      <strong>{{ t('来自文件的复核记录','Review from file') }}</strong>
      <label>{{ t('文件中的记录','Run from file') }}
        <select data-testid="renal-file-run" :value="imported.selectedId ?? ''" @change="selectRun">
          <option v-if="!imported.selectedId" disabled value="">{{ t('选择记录','Select run') }}</option>
          <option v-for="r in imported.runs" :key="r.id" :value="r.id">{{ new Date(r.appliedAt).toLocaleString(locale) }} · {{ r.id.slice(-8) }}</option>
        </select>
      </label>
      <table v-if="run">
        <thead><tr><th>{{ t('候选','Candidate') }}</th><th>{{ t('模型体积','Model volume') }} (mL)</th><th>{{ t('复核状态','Review status') }}</th></tr></thead>
        <tbody><tr v-for="lesion in run.lesions" :key="lesion.mask_id">
          <td><label><input type="radio" :checked="run.selectedLesion === lesion.mask_id" @change="updateRun({selectedLesion:lesion.mask_id})">
            {{ lesion.side === 'left' ? t('左肾','Left kidney') : t('右肾','Right kidney') }} #{{ lesion.number }}</label></td>
          <td>{{ volume.format(lesion.volume_ml) }}</td>
          <td><select :aria-label="t('复核状态','Review status')" :value="run.reviews.get(lesion.mask_id) ?? 'pending'" @change="review(lesion.mask_id,$event)">
            <option v-for="d in decisions" :key="d" :value="d">{{ decisionLabels[d] }}</option>
          </select></td>
        </tr></tbody>
      </table>
      <p v-if="selectedLesion">
        {{ t('中心 LPS','Center LPS') }} (mm): {{ selectedLesion.center_lps_mm.map(v => v.toFixed(1)).join(', ') }} ·
        {{ t('体素数','Voxel count') }}: {{ selectedLesion.voxel_count }}
      </p>
      <div class="file-actions">
        <button v-if="selectedLesion && locate" type="button" data-testid="renal-file-locate"
          :disabled="!contextKey || !canLocate || locating" @click="locateSaved">
          <AppIcon name="crosshair" :size="14" /> {{ t('定位文件中的中心','Locate saved center') }}
        </button>
        <button type="button" data-testid="renal-file-resave" @click="save(true)">
          <AppIcon name="save" :size="14" /> {{ t('保存文件副本','Save file copy') }}
        </button>
        <button type="button" data-testid="renal-file-close" @click="closeFile">
          <AppIcon name="close" :size="14" /> {{ t('关闭文件','Close file') }}
        </button>
      </div>
    </section>
    <p v-if="status" role="status">{{ messages[status][zh ? 0 : 1] }}</p>
  </section>
</template>

<style scoped>
.renal-files, .renal-files section { display:grid; gap:8px; min-width:0; }
.file-actions { display:flex; flex-wrap:wrap; gap:6px; }
.file-actions button { display:inline-flex; align-items:center; gap:4px; }
.renal-files button, .renal-files select { min-height:32px; padding:4px 8px; border-radius:4px;
  background:var(--theme-surface-card); border:1px solid var(--theme-border-strong); color:var(--theme-text-primary); }
.renal-files button:enabled { cursor:pointer; }
.renal-files button:disabled { opacity:.55; }
.renal-files :is(button,select,input):focus-visible { outline:2px solid currentColor; outline-offset:2px; }
.renal-files select { max-width:100%; }
.renal-files table { width:100%; text-align:start; }
.renal-files th { text-align:inherit; }
.renal-files p { margin:0; }
</style>
