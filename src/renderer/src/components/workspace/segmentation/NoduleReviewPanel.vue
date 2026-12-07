<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { saveBinaryFile } from '../../../platform/exporting'
import { MAX_NODULE_REVIEW_FILE_BYTES } from '../../../rendering/segmentation/noduleReviewFile'
import AppIcon from '../../AppIcon.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { ctAiEnabled, setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import { reasonLabel } from '../../../composables/segmentation/localAiPresentation'
const props = defineProps<{ closable?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const state = inject(ORGAN_MASKS, null)
const singleBusy = inject(SINGLE_CT_ACTIVITY,null)
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const runTime = computed(() => new Intl.DateTimeFormat(locale.value, { year:'numeric', month:'2-digit',
  day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }))
const center = computed(() => {
  const p = state?.detection.value?.candidates[state.candidateIndex.value]?.center_lps_mm
  return p?.length === 3 && p.every(Number.isFinite) ? p.map(v => v.toFixed(1)).join(', ') : ''
})
function selectCandidate(event: Event) {
  const select = event.currentTarget as HTMLSelectElement
  if (!state) return
  void state.locateCandidate(Number(select.value))
  select.value = String(state.candidateIndex.value)
}
let mounted = true, handoff = false
const fileInput=ref<HTMLInputElement|null>(null), fileStatus=ref(''), reading=ref(false)
let restore:((text:string)=>void)|null=null
watch(()=>state?.canLoadReview.value,()=>{fileStatus.value=''}, {flush:'sync'})
function chooseFile() {
  restore=state?.beginReviewImport() ?? null
  if (restore && fileInput.value) { fileInput.value.value=''; fileInput.value.click() }
}
async function loadFile(event: Event) {
  const apply=restore, file=(event.currentTarget as HTMLInputElement).files?.[0]
  restore=null
  if (!file || !apply || reading.value) return
  reading.value=true; fileStatus.value=''
  try {
    if (file.size>MAX_NODULE_REVIEW_FILE_BYTES) throw new Error('nodule-review-file-too-large')
    const text=await file.text()
    if (!mounted) return
    apply(text)
    fileStatus.value=zh.value ? '已恢复复核记录。' : 'Review restored.'
  } catch (e) {
    const code=e instanceof Error ? e.message : ''
    if (code==='nodule-review-source-mismatch' || code==='source-not-current')
      fileStatus.value=zh.value ? '未导入：复核文件与当前影像或时相不匹配，或所选切面已改变。' : 'Not imported: the source or phase differs, or the selected plane changed.'
    else if (code==='nodule-history-limit') fileStatus.value=reasonLabel(code, zh.value)
    else if (code==='nodule-review-file-too-large')
      fileStatus.value=zh.value ? '未导入：复核文件超过大小限制。' : 'Not imported: review file exceeds the size limit.'
    else fileStatus.value=zh.value ? '未导入：无法读取此格式的复核文件。' : 'Not imported: invalid or unreadable review file.'
  } finally {reading.value=false}
}
async function saveReview() {
  if (!state?.canSaveReview.value) return
  try {
    await saveBinaryFile({data:new TextEncoder().encode(state.exportReview()),fileName:'nodule-review.json',
      mimeType:'application/json',preference:{locationMode:'default'}})
    fileStatus.value=zh.value ? '已导出复核记录。' : 'Review exported.'
  } catch {fileStatus.value=zh.value ? '未能导出复核记录。' : 'Could not export review.'}
}
async function edit() {
  if (await state?.editCandidate() && mounted && props.closable) {
    handoff = true
    emit('close')
  }
}
onBeforeUnmount(() => {
  mounted = false
  if (!handoff) state?.stopBrush()
})
function review(event: Event) {
  const decision = (event.target as HTMLSelectElement).value
  if (decision === 'pending' || decision === 'accepted' || decision === 'dismissed') state?.reviewCandidate(decision)
}
function clearInactive() {
  if (state?.canClearInactiveDetections.value && window.confirm(zh.value
    ? '清除其他影像和时相在本次会话中的肺结节记录及复核决定？当前结果不变。'
    : 'Clear nodule runs and reviews for other images and phases in this session? The current results will be kept.'))
    state.clearInactiveDetections()
}
</script>
<template>
    <section v-if="state" class="nodule-review">
      <header><h3>{{ zh ? '肺结节候选' : 'Lung nodule candidates' }}</h3>
        <button v-if="closable" type="button" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><AppIcon name="close" :size="16"/></button>
      </header>
      <div class="controls">
        <button type="button" data-testid="nodule-load-review" :disabled="!state.canLoadReview.value || reading" @click="chooseFile"
          :title="zh ? '打开复核文件（当前影像须无运行记录）' : 'Open review file (requires empty history for this image)'">
          <AppIcon name="import" :size="14"/> {{ zh ? '打开复核文件' : 'Open review' }}
        </button>
        <input ref="fileInput" hidden type="file" accept=".json,application/json" data-testid="nodule-load-review-file" @change="loadFile"/>
        <button type="button" data-testid="nodule-save-review" :disabled="!state.canSaveReview.value" @click="saveReview">
          <AppIcon name="save" :size="14"/> {{ zh ? '保存复核文件' : 'Save review' }}
        </button>
      </div>
      <p v-if="fileStatus" data-testid="nodule-file-status" role="status">{{ fileStatus }}</p>
      <p v-if="state.unsupportedReviewPhase.value">{{ zh ? '尚未确认时相组，仅可在当前会话内复核。' : 'Phase group not confirmed. Review is available in this session only.' }}</p>
      <button v-if="ctAiEnabled" class="measure" type="button" data-testid="nodule-detect" :disabled="singleBusy || state.detecting.value || !state.canEdit.value" @click="!singleBusy && state.detectNodules()">
        <AppIcon name="play" :size="14"/>{{ state.detecting.value ? (zh ? '检测中…' : 'Detecting…') : (zh ? '检测候选' : 'Detect candidates') }}
      </button>
      <button v-else class="measure" type="button" data-testid="nodule-enable-ai" @click="setCtAiEnabled(true)">
        {{ zh ? '启用 CT AI' : 'Enable CT AI' }}
      </button>
      <p v-if="state.detectionError.value" role="status">{{ reasonLabel(state.detectionError.value,zh) }}</p>
      <button v-if="state.canClearInactiveDetections.value" type="button" @click="clearInactive">
        {{ zh ? '清除其他来源的记录' : 'Clear other source histories' }}
      </button>
      <template v-if="state.detection.value">
        <div class="controls">
          <label>{{ zh ? '本次会话的运行记录' : 'Session runs' }}
            <select data-testid="nodule-run" :value="state.detection.value.run_id" @change="state.selectDetection(($event.target as HTMLSelectElement).value)">
              <option v-for="run in state.detectionRunOptions.value" :key="run.id" :value="run.id">{{ runTime.format(run.receivedAt) }} · {{ run.id.slice(0,8) }}</option>
            </select>
          </label>
          <button type="button" :aria-label="zh ? '移除本次记录' : 'Remove this run'" :title="zh ? '移除本次记录' : 'Remove this run'" @click="state.removeDetection()"><AppIcon name="trash" :size="16"/></button>
        </div>
        <p data-testid="nodule-summary">{{ zh ? '模型' : 'Model' }} {{ state.detection.value.bundle_version }} · {{ state.detection.value.device.toUpperCase() }} · {{ state.detection.value.candidates.length }} {{ zh ? '个候选' : state.detection.value.candidates.length === 1 ? 'candidate' : 'candidates' }}</p>
        <p v-if="!state.detection.value.candidates.length" role="status">{{ zh ? '模型未返回候选' : 'No candidates returned by the model' }}</p>
        <label v-else>{{ zh ? '候选 / 模型分数' : 'Candidate / model score' }}
          <select :value="state.candidateIndex.value" :disabled="!state.canChooseCandidate.value" data-testid="nodule-candidates" @change="selectCandidate">
            <option v-for="(candidate,i) in state.detection.value.candidates" :key="i" :value="i">#{{ i+1 }} · {{ candidate.score.toFixed(3) }}</option>
          </select>
        </label>
        <p v-if="center" data-testid="nodule-center">LPS (mm): {{ center }}</p>
        <p v-if="state.restoredRun.value" data-testid="nodule-restored-run">
          {{ zh ? '来源：复核文件（非本次推理）。' : 'Source: review file (not inferred in this session).' }}
        </p>
        <div v-if="state.detection.value.candidates.length" class="controls">
          <template v-if="state.detection.value.candidates.length > 1">
            <button type="button" data-testid="nodule-previous" :title="zh ? '上一个候选' : 'Previous candidate'" :aria-label="zh ? '上一个候选' : 'Previous candidate'"
              :disabled="!state.canChooseCandidate.value || state.candidateIndex.value === 0"
              @click="state.locateCandidate(state.candidateIndex.value - 1)"><AppIcon name="chevron-left" :size="16"/></button>
            <button type="button" data-testid="nodule-next" :title="zh ? '下一个候选' : 'Next candidate'" :aria-label="zh ? '下一个候选' : 'Next candidate'"
              :disabled="!state.canChooseCandidate.value || state.candidateIndex.value + 1 >= state.detection.value.candidates.length"
              @click="state.locateCandidate(state.candidateIndex.value + 1)"><AppIcon name="chevron-right" :size="16"/></button>
          </template>
          <button type="button" data-testid="nodule-locate" :disabled="!state.canChooseCandidate.value"
            :aria-label="zh ? '定位到候选中心' : 'Locate candidate center'" :title="zh ? '定位到候选中心' : 'Locate candidate center'"
            @click="state.locateCandidate()"><AppIcon name="crosshair" :size="16"/></button>
          <button type="button" data-testid="nodule-edit" :disabled="!state.canEditCandidate.value"
            :aria-label="zh ? '编辑候选蒙版' : 'Edit candidate mask'" :title="zh ? '编辑候选蒙版' : 'Edit candidate mask'"
            @click="edit"><AppIcon name="annotate" :size="16"/></button>
          <select data-testid="nodule-review" :aria-label="zh ? '候选复核' : 'Candidate review'" :value="state.candidateReview.value" @change="review">
            <option value="pending">{{ zh ? '待复核' : 'Pending' }}</option>
            <option value="accepted">{{ zh ? '已接受' : 'Accepted' }}</option>
            <option value="dismissed">{{ zh ? '已排除' : 'Dismissed' }}</option>
          </select>
          <label><input v-model="state.showCandidate.value" type="checkbox" data-testid="nodule-visible"/>{{ zh ? '显示候选框' : 'Show box' }}</label>
        </div>
      </template>
    </section>
</template>
<style scoped>
.nodule-review { display:grid; gap:10px; padding:12px; min-width:0; color:var(--theme-text-primary); background:var(--theme-surface-panel-solid); }
h3, p { margin:0; } h3 { font-size:14px; } p, label, select, .measure { font-size:12px; }
header,.controls,label { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
header { justify-content:space-between; }
button,select { border:1px solid var(--theme-border-soft); border-radius:4px; padding:4px 8px; }
.measure { justify-self:start; display:inline-flex; align-items:center; gap:6px; }
button:disabled { opacity:.5; }
label, select { min-width:0; max-width:100%; }
select { color:inherit; background:var(--theme-surface-panel-solid); }
</style>
