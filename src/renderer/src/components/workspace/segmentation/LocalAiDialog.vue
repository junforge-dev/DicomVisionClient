<script setup lang="ts">
import { protectBackendWork } from '../../../composables/workspace/core/backendRestart'
import { computed, inject, onBeforeUnmount, ref, toRef, watch } from 'vue'
import AppIcon from '../../AppIcon.vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { useLocalAi, type LocalAiTarget, type ReportFrameProof } from '../../../composables/segmentation/useLocalAi'
import { organLabel, reasonLabel, stageLabel } from '../../../composables/segmentation/localAiPresentation'
import { localAiApi, type LocalAiApi } from '../../../services/localAi'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { sourceIdentity } from '../../../rendering/segmentation/maskFrames'
import { ctBatchNextTasks, useCtTaskBatch, type CtBatchTask } from '../../../composables/segmentation/useCtTaskBatch'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import type { RenalLesionSummary, SourceKeyResponse } from '@shared/generated/backendApi'
import LocalAiSettingsPanel from '../../sidebar/settings/LocalAiSettingsPanel.vue'
import { ctAiEnabled } from '../../../composables/ui/ctAiPreference'

const props = defineProps<{ isOpen: boolean; batchMode?:boolean; target: LocalAiTarget | null; api?: LocalAiApi
  matchesReportFrame?: ReportFrameProof
  renalAction?: (action: 'locate' | 'edit', source: SourceKeyResponse, lesion: RenalLesionSummary, signal: AbortSignal) => Promise<boolean>
  renalActionReady?: (action: 'locate' | 'edit', source: SourceKeyResponse, lesion: RenalLesionSummary) => boolean }>()
const emit = defineEmits<{ close: []; applied: []; single: []; nodules: []; files: [] }>()
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const ai = useLocalAi({ target: toRef(props, 'target'), api: props.api,
  matchesReportFrame: (source, display) => props.matchesReportFrame?.(source, display) ?? null })
const { capabilities, job, selectedOrgans, device, reason, preparationError, preparing, working, cancelPending, startUncertain, canRecoverStart, canStart, canApply } = ai
const { analysisKind, jobAnalysisKind, renalLesions, selectedRenalMaskId } = ai
const renalJob = computed(() => jobAnalysisKind.value === 'renal_cysts')
const emptyRenalResult = computed(() => renalJob.value && renalLesions.value?.length === 0)
const selectedLesion = computed(() => renalLesions.value?.find(l => l.mask_id === selectedRenalMaskId.value))
const handingOff = ref(false)
const handoffFailed = ref(false)
const masks = inject(ORGAN_MASKS,null)
const api = props.api ?? localAiApi
const tasks = ['renal_cysts','nodules'] as const
const selection = ref<CtBatchTask[]>([])
const batchSource = () => props.target?.confirmed && !props.target.editing ? masks?.batchSource() ?? null : null
const displayContext = computed(() => JSON.stringify([props.target?.viewId, props.target?.seriesId,
  props.target?.phaseId, props.target?.fourDSourceSeriesId, props.target?.expectedStablePhaseKey]))
const batch = useCtTaskBatch({
  source:batchSource,
  context:() => displayContext.value,
  run:(task,source,signal) => task === 'renal_cysts' ? ai.runRenalBatchTask(source,signal) : masks!.runNoduleBatchTask(source,signal)
})
watch([() => api.scope?.(), () => api.authority?.value], () => batch.invalidate(), {flush:'sync'})
const currentRenal = computed(() => {
  const source = batchSource(), result = job.value
  return !!(source && result && result.id === batch.resultIds.value.renal_cysts &&
    renalJob.value && renalLesions.value !== null && sourceIdentity(source) === sourceIdentity(result.source_key))
})
const currentNoduleId = computed(() => {
  const id = batch.resultIds.value.nodules
  return id && batchSource() && masks?.hasLiveDetection(id) ? id : null
})
function openBatchNodules() {
  const id = currentNoduleId.value
  if (!masks || !id || batchLocked.value) return
  if (masks.detection.value?.run_id !== id) masks.selectDetection(id)
  const result = masks.detection.value, source = batchSource()
  if (result?.run_id === id && source && sourceIdentity(source) === sourceIdentity(result.source_key)) emit('nodules')
}
const workerActive = computed(() => !!(job.value && ['queued','preparing','running','validating'].includes(job.value.state)) ||
  (!!job.value?.cleanup_state && job.value.cleanup_state !== 'clear') || startUncertain.value || cancelPending.value || working.value)
const singleActivity = inject(SINGLE_CT_ACTIVITY,null)
watch(workerActive, active => { if (singleActivity) singleActivity.value = active }, {immediate:true,flush:'sync'})
onBeforeUnmount(() => { if (singleActivity) singleActivity.value = false })
const otherWorker = computed(() => masks?.detecting.value || masks?.measuring.value || api.probing?.value)
const batchLocked = computed(() => batch.busy.value || masks?.batchBusy.value)
const nextTasks = computed(() => ctBatchNextTasks(selection.value,batch.states.value))
const retrying = computed(() => nextTasks.value.some(t => ['failed','cancelled'].includes(batch.states.value[t] ?? '')))
const rerunning = computed(() => nextTasks.value.some(t => batch.states.value[t] === 'completed'))
const canBatch = computed(() => ctAiEnabled.value && !batchLocked.value && !otherWorker.value &&
  !workerActive.value && !preparing.value && !handingOff.value && masks?.canReserveBatch.value && !!batchSource() && nextTasks.value.length > 0 &&
  (!nextTasks.value.includes('renal_cysts') || ai.canQueueRenal.value))
async function startBatch() {
  if (!canBatch.value) return
  const release = masks?.reserveBatch()
  if (!release) return
  settingsOpen.value = false
  try { await batch.start(nextTasks.value) } finally { release() }
}
const taskLabels = {renal_cysts:['肾囊肿候选分割','Renal cyst segmentation'],nodules:['肺结节检测','Lung nodule detection']}
const stateLabels = {queued:['排队中','Queued'],running:['运行中','Running'],completed:['已完成','Completed'],
  failed:['失败','Failed'],cancelled:['已取消','Cancelled']}
const reportOpen = ref(false)
const { archivedRenalRuns } = ai
const historyId = ref('')
const batchArchiveId = computed(() => batchSource() && archivedRenalRuns.value.find(
  run => run.id === batch.resultIds.value.renal_cysts)?.id)
function openBatchRenal() {
  if (batchLocked.value) return
  if (currentRenal.value) emit('single')
  else if (batchArchiveId.value) historyId.value = batchArchiveId.value
}
const archivedRun = computed(() => archivedRenalRuns.value.find(run => run.id === historyId.value))
watch(archivedRun, run => { if (!run) historyId.value = '' }, {flush:'sync'})
const reportAvailable = computed(() => !ctAiEnabled.value && !props.target?.editing &&
  (ai.hasCurrentRenalReport() || archivedRenalRuns.value.length > 0))
function openReport(): void {
  if (!reportAvailable.value) return
  historyId.value = ai.hasCurrentRenalReport() ? '' : archivedRenalRuns.value[0]?.id ?? ''
  reportOpen.value = true
}
let handoff: AbortController | null = null
function close(): void { handoff?.abort(); reportOpen.value = false; historyId.value = ''; emit('close') }
watch(reportAvailable, available => { if (!available) reportOpen.value = false }, {flush:'sync'})
const selectedReportId = computed(() => historyId.value || job.value?.id || null)
defineExpose({ reportAvailable, openReport, exportableRenalRuns:ai.exportableRenalRuns, selectedReportId })
const title = computed(() => reportOpen.value ? (zh.value ? '肾囊肿报告' : 'Renal cyst report') :
  props.batchMode ? (zh.value ? '病灶批量分析' : 'Batch lesion analysis') : (zh.value ? '自动分割' : 'Automatic Segmentation'))
const reviewEnabled = computed(() => (props.isOpen || reportOpen.value) && renalJob.value && job.value?.state === 'applied' &&
  props.target?.confirmed && !props.target.editing && !working.value && !handingOff.value)
const actionReady = computed(() => {
  const lesion = selectedLesion.value, currentJob = job.value
  if (!reviewEnabled.value || !props.renalAction || !lesion || !currentJob ||
      (!ctAiEnabled.value && (ai.reportFrameProof.value !== true || !props.renalActionReady))) return { locate: false, edit: false }
  return {
    locate: props.renalActionReady?.('locate', currentJob.source_key, lesion) ?? true,
    edit: props.renalActionReady?.('edit', currentJob.source_key, lesion) ?? true
  }
})
const reviewLabels = computed(() => zh.value
  ? { pending: '待复核', accepted: '已接受', rejected: '已拒绝' }
  : { pending: 'Pending', accepted: 'Accepted', rejected: 'Rejected' })
const volumeFormat = computed(() => new Intl.NumberFormat(locale.value, { maximumSignificantDigits: 4 }))
const candidateLabel = (lesion: Pick<RenalLesionSummary, 'side' | 'number'>) =>
  `${lesion.side === 'left' ? (zh.value ? '左肾' : 'Left kidney') : (zh.value ? '右肾' : 'Right kidney')} #${lesion.number}`
function changeReview(maskId: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (reviewEnabled.value && (value === 'pending' || value === 'accepted' || value === 'rejected'))
    ai.reviewRenalLesion(maskId, value)
}
let handoffContext = 0
watch([() => job.value?.id, () => props.isOpen, displayContext], () => {
  handoff?.abort()
  handoffContext++
  handoffFailed.value = false
}, { flush: 'sync' })
onBeforeUnmount(() => { handoff?.abort(); handoffContext++ })
watch(selectedRenalMaskId, () => { handoffFailed.value = false })
async function openLesion(action: 'locate' | 'edit') {
  const lesion = selectedLesion.value, currentJob = job.value
  if (!actionReady.value[action] || !ai.hasCurrentRenalReport() || !props.renalAction || !lesion || !currentJob) return
  const controller = new AbortController()
  handoff = controller
  handingOff.value = true
  const context = handoffContext
  handoffFailed.value = false
  try {
    const accepted = await props.renalAction(action, currentJob.source_key, lesion, controller.signal)
    if (!controller.signal.aborted && context === handoffContext) {
      if (accepted) { reportOpen.value = false; emit('close') }
      else handoffFailed.value = true
    }
  } catch { if (context === handoffContext) handoffFailed.value = true }
  finally { handoff = null; handingOff.value = false }
}
const search = ref('')
const settingsOpen = ref(false)
const organs = computed(() => (capabilities.value?.organs ?? ['liver', 'spleen', 'kidney_left', 'kidney_right'])
  .filter(o => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(o))
  .filter(o => `${o} ${organLabel(o)}`.toLowerCase().includes(search.value.trim().toLowerCase())))
const terminal = computed(() => !!job.value && ['applied', 'cancelled', 'discarded', 'failed'].includes(job.value.state))
const taskLocked = computed(() => batchLocked.value || working.value || handingOff.value || startUncertain.value || (!!job.value && !terminal.value))
protectBackendWork(() => Boolean(taskLocked.value || workerActive.value || preparing.value))
const status = computed(() => {
  if (job.value?.state === 'applied') return stageLabel('applied', zh.value)
  if (emptyRenalResult.value && job.value?.state === 'ready' && reason.value === 'pending-result') return zh.value ? '任务已完成' : 'Run complete'
  if (analysisKind.value === 'renal_cysts' && reason.value === 'select-organs') return zh.value
    ? '本地模型不支持双侧肾囊肿分割。' : 'The local model does not support both renal cyst labels.'
  if (job.value?.state === 'ready' && !canApply.value && !working.value && !preparing.value && reason.value === 'pending-result') return reasonLabel('target-mismatch', zh.value)
  return reason.value ? reasonLabel(reason.value, zh.value) : (zh.value ? '已准备' : 'Prepared')
})
async function apply(): Promise<void> { if (await ai.applyReady()) emit('applied') }
const dialogOpen = ref(false)
watch([() => props.isOpen, () => props.batchMode], ([open]) => {
  historyId.value = ''
  dialogOpen.value = open && ctAiEnabled.value
  settingsOpen.value = false
  if (dialogOpen.value && !props.batchMode && !batchLocked.value) void ai.refresh()
}, { immediate:true })
watch(ctAiEnabled, enabled => {
  handoff?.abort()
  if (enabled) return
  handoffContext++; settingsOpen.value = false; dialogOpen.value = false
  if (props.isOpen) emit('close')
}, { flush:'sync' })
</script>

<template>
  <Teleport to="body">
    <div v-if="ctAiEnabled || (reportOpen && reportAvailable)" v-show="dialogOpen || reportOpen" class="ai-backdrop" @keydown.esc="close">
      <section role="dialog" aria-modal="true" :aria-label="title" class="ai-dialog">
        <header>
          <h2><AppIcon name="segmentation" :size="20" />{{ title }}</h2>
          <div class="ai-header-actions">
            <button v-if="masks?.presentedReviewContext?.value && ai.exportableRenalRuns.value.length && !props.target?.editing"
              type="button" data-testid="ai-renal-files" :title="zh ? '肾囊肿复核文件' : 'Renal review files'"
              :aria-label="zh ? '肾囊肿复核文件' : 'Renal review files'" @click="emit('files')"><AppIcon name="save" :size="18"/></button>
            <button v-if="ctAiEnabled && !archivedRun" type="button" :disabled="batchLocked" :title="zh ? 'AI 环境' : 'AI Environment'" :aria-label="zh ? 'AI 环境' : 'AI Environment'" @click="settingsOpen = !settingsOpen"><AppIcon name="settings" :size="18" /></button>
            <button type="button" :title="zh ? '关闭' : 'Close'" :aria-label="zh ? '关闭' : 'Close'" @click="close"><AppIcon name="close" :size="18" /></button>
          </div>
        </header>
        <div v-if="ctAiEnabled && batchMode && !archivedRun" class="ai-body">
          <LocalAiSettingsPanel v-if="settingsOpen" />
          <fieldset class="batch-tasks">
            <legend>{{ zh ? '分析项目' : 'Analysis tasks' }}</legend>
            <div v-for="task in tasks" :key="task" class="batch-row">
              <label>
                <input v-model="selection" type="checkbox" :value="task" :disabled="batchLocked" :data-testid="'batch-task-'+task" />
                {{ taskLabels[task][zh ? 0 : 1] }}
              </label>
              <span v-if="batch.states.value[task]" role="status" :data-testid="'batch-state-'+task" :data-state="batch.states.value[task]">
                {{ stateLabels[batch.states.value[task]!][zh ? 0 : 1] }}
              </span>
              <p v-if="batch.errors.value[task]">{{ reasonLabel(batch.errors.value[task],zh) }}</p>
            </div>
          </fieldset>
          <div class="batch-results">
            <button v-if="batch.states.value.renal_cysts === 'completed' && (currentRenal || batchArchiveId)"
              type="button" data-testid="batch-renal-result" :disabled="batchLocked" @click="openBatchRenal">
              {{ zh ? '查看肾囊肿结果' : 'Review renal cyst result' }}
            </button>
            <button v-if="batch.states.value.nodules === 'completed' && currentNoduleId" type="button" data-testid="batch-nodule-result"
              :disabled="batchLocked" @click="openBatchNodules">{{ zh ? '查看肺结节候选' : 'Review lung nodules' }}</button>
          </div>
          <p v-if="!batch.busy.value && !batchSource()" role="status">{{ reasonLabel('unconfirmed-target',zh) }}</p>
          <p v-else-if="!batch.busy.value && (workerActive || otherWorker)" role="status">{{ reasonLabel('local_ai_busy',zh) }}</p>
          <p v-else-if="!batch.busy.value && nextTasks.includes('renal_cysts') && job?.state === 'ready'" role="status">
            {{ zh ? '再次运行肾囊肿分割前，请先导入或丢弃已有结果。' : 'Import or discard the current renal result before running segmentation again.' }}
          </p>
        </div>
        <div v-else class="ai-body">
          <label v-if="archivedRenalRuns.length && (!ctAiEnabled || !batchMode)" class="history-picker">{{ zh ? '肾囊肿复核记录' : 'Renal review history' }}
            <select v-model="historyId" data-testid="renal-history-select" :disabled="handingOff">
              <option v-if="ctAiEnabled || ai.hasCurrentRenalReport()" value="">{{ zh ? '当前任务' : 'Current task' }}</option>
              <option v-for="run in archivedRenalRuns" :key="run.id" :value="run.id">
                {{ new Date(run.appliedAt).toLocaleString(locale) }} · {{ run.id.slice(-8) }}
              </option>
            </select>
          </label>
          <section v-if="archivedRun" class="ai-result" data-testid="renal-history-report">
            <strong>{{ zh ? '已导入结果（只读）' : 'Imported result (read-only)' }}</strong>
            <table class="renal-table">
              <thead><tr><th>{{ zh ? '候选' : 'Candidate' }}</th><th>{{ zh ? '模型体积' : 'Model volume' }} (mL)</th><th>{{ zh ? '复核状态' : 'Review status' }}</th></tr></thead>
              <tbody><tr v-for="lesion in archivedRun.lesions" :key="lesion.mask_id">
                <td>{{ candidateLabel(lesion) }}</td><td>{{ volumeFormat.format(lesion.volume_ml) }}</td>
                <td>{{ reviewLabels[archivedRun.reviews.get(lesion.mask_id) ?? 'pending'] }}</td>
              </tr></tbody>
            </table>
          </section>
          <template v-else>
          <LocalAiSettingsPanel v-if="ctAiEnabled && settingsOpen" />
          <div v-if="ctAiEnabled" class="ai-selection-toolbar">
            <label>{{ zh ? '任务' : 'Task' }}
              <select v-model="analysisKind" data-testid="ai-task" :disabled="taskLocked">
                <option value="organs">{{ zh ? '器官分割' : 'Organ segmentation' }}</option>
                <option value="renal_cysts">{{ zh ? '肾囊肿候选分割' : 'Renal cyst candidate segmentation' }}</option>
              </select>
            </label>
            <label>{{ zh ? '设备' : 'Device' }}
              <select v-model="device" :disabled="taskLocked">
                <option value="auto">{{ zh ? '自动' : 'Auto' }}</option>
                <option v-for="d in capabilities?.devices ?? []" :key="d" :value="d">{{ d }}</option>
              </select>
            </label>
          </div>
          <template v-if="ctAiEnabled && analysisKind === 'organs'">
            <input v-model="search" data-testid="ai-organ-search" type="search" :aria-label="zh ? '搜索器官' : 'Search organs'" :placeholder="zh ? '搜索器官' : 'Search organs'" />
            <div class="ai-organ-list">
              <label v-for="organ in organs" :key="organ">
                <input v-model="selectedOrgans" type="checkbox" :value="organ" :disabled="taskLocked" />
                <span>{{ organLabel(organ) }}</span>
              </label>
            </div>
            <div class="ai-count">{{ zh ? '已选择' : 'Selected' }}: {{ selectedOrgans.length }}</div>
          </template>
          <p v-else-if="ctAiEnabled" data-testid="ai-renal-labels">{{ zh ? '模型标签' : 'Model labels' }}:
            {{ organLabel('kidney_cyst_left') }} · {{ organLabel('kidney_cyst_right') }}</p>
          <section v-if="job && (ctAiEnabled || ai.hasCurrentRenalReport())" class="ai-result" aria-live="polite">
            <strong>{{ renalJob ? (zh ? '肾囊肿候选蒙版' : 'Renal cyst candidate masks') : (zh ? '自动分割结果' : 'Automatic Result') }}</strong>
            <p v-if="!emptyRenalResult || job.state !== 'ready'">{{ cancelPending ? reasonLabel('cancel-pending', zh) : stageLabel(job.stage, zh) }}</p>
            <template v-if="!renalJob && job.result_summary">
              <p>{{ job.result_summary.organs.map(organLabel).join(', ') }}</p>
              <p v-if="job.result_summary.empty_organs.length">{{ zh ? '空结果' : 'Empty results' }}: {{ job.result_summary.empty_organs.map(organLabel).join(', ') }}</p>
            </template>
            <template v-if="renalJob && renalLesions !== null">
              <p v-if="emptyRenalResult" data-testid="ai-renal-empty">{{ zh ? '本次分割未返回候选蒙版。' : 'This run returned no candidate masks.' }}</p>
              <template v-else>
                <table class="renal-table">
                  <thead><tr><th scope="col">{{ zh ? '候选蒙版' : 'Candidate mask' }}</th>
                    <th scope="col">{{ zh ? '模型体积' : 'Model volume' }} (mL)</th><th scope="col">{{ zh ? '复核状态' : 'Review status' }}</th></tr></thead>
                  <tbody><tr v-for="lesion in renalLesions" :key="lesion.mask_id" data-testid="ai-renal-lesion">
                    <td><label><input type="radio" name="renal-candidate" :checked="selectedRenalMaskId === lesion.mask_id"
                      :disabled="!reviewEnabled" @change="ai.selectRenalLesion(lesion.mask_id)"> {{ candidateLabel(lesion) }}</label></td>
                    <td>{{ volumeFormat.format(lesion.volume_ml) }}</td>
                    <td><select :aria-label="`${candidateLabel(lesion)} · ${zh ? '复核状态' : 'Review status'}`"
                      :value="ai.renalReviewStatus(lesion.mask_id)" :disabled="!reviewEnabled" @change="changeReview(lesion.mask_id, $event)">
                      <option v-for="(label, value) in reviewLabels" :key="value" :value="value">{{ label }}</option>
                    </select></td>
                  </tr></tbody>
                </table>
                <p v-if="selectedLesion" data-testid="ai-renal-model-center">{{ zh ? '原始模型中心' : 'Original model center' }} · LPS (mm): {{ selectedLesion.center_lps_mm.map(v => v.toFixed(1)).join(', ') }}</p>
                <div v-if="job.state === 'applied'" class="renal-actions">
                  <button type="button" data-testid="ai-renal-locate" :disabled="!actionReady.locate" @click="openLesion('locate')">
                    <AppIcon name="crosshair" :size="16" />{{ zh ? '定位候选' : 'Locate candidate' }}
                  </button>
                  <button type="button" data-testid="ai-renal-edit" :disabled="!actionReady.edit" @click="openLesion('edit')">
                    <AppIcon name="annotate" :size="16" />{{ zh ? '编辑蒙版' : 'Edit mask' }}
                  </button>
                </div>
                <p v-if="handoffFailed" role="alert">{{ zh ? '无法在当前视图打开此候选蒙版。' : 'Could not open this candidate mask in the current view.' }}</p>
              </template>
            </template>
            <p v-if="job.expires_at && job.state === 'ready'">{{ zh ? '过期时间' : 'Expires' }}: {{ new Date(job.expires_at * 1000).toLocaleString(locale) }}</p>
          </section>
          <p v-if="ctAiEnabled" role="status">{{ status }}</p>
          <p v-if="job?.state === 'applied' && preparationError" data-testid="ai-preparation-error">{{ zh ? '下一任务准备失败：' : 'Next task preparation failed: ' }}{{ reasonLabel(preparationError, zh) }}</p>
          </template>
        </div>
        <footer v-if="ctAiEnabled && batchMode && archivedRun">
          <button type="button" data-testid="batch-history-back" @click="historyId = ''">{{ zh ? '返回批次' : 'Back to batch' }}</button>
        </footer>
        <footer v-else-if="ctAiEnabled && batchMode">
          <button v-if="batch.busy.value" type="button" data-testid="batch-cancel" @click="batch.cancel()">
            <AppIcon name="stop" :size="16" />{{ zh ? '取消批次' : 'Cancel batch' }}
          </button>
          <button v-else type="button" data-testid="batch-run" :disabled="!canBatch" @click="startBatch">
            <AppIcon name="play" :size="16" />{{ retrying ? (zh ? '重试未完成项目' : 'Retry unfinished tasks') :
              rerunning ? (zh ? '重新运行所选项目' : 'Rerun selected tasks') : (zh ? '运行所选项目' : 'Run selected tasks') }}
          </button>
        </footer>
        <footer v-else-if="ctAiEnabled && !archivedRun">
          <button type="button" data-testid="ai-prepare" :disabled="preparing || working || batchLocked" @click="ai.refresh"><AppIcon name="sync" :size="16" />{{ zh ? '重新准备' : 'Prepare Again' }}</button>
          <button v-if="startUncertain" type="button" data-testid="ai-recover-start" :disabled="!canRecoverStart || batchLocked || otherWorker" @click="ai.recoverStart"><AppIcon name="sync" :size="16" />{{ zh ? '恢复提交' : 'Recover Submission' }}</button>
          <button v-if="job && !terminal" type="button" :disabled="working || batchLocked" @click="ai.cancel"><AppIcon name="stop" :size="16" />{{ zh ? '取消任务' : 'Cancel Job' }}</button>
          <button v-if="job && job.state !== 'applied' && job.state !== 'discarded'" type="button" data-testid="ai-discard" :disabled="working || batchLocked" @click="ai.discard"><AppIcon name="trash" :size="16" />{{ zh ? '丢弃' : 'Discard' }}</button>
          <button v-if="job?.state === 'ready'" type="button" data-testid="ai-apply" :disabled="!canApply || batchLocked" @click="apply"><AppIcon name="check" :size="16" />{{ zh ? '导入结果' : 'Import Result' }}</button>
          <button v-else type="button" data-testid="ai-start" :disabled="!canStart || handingOff || batchLocked || otherWorker" @click="ai.start"><AppIcon name="play" :size="16" />{{ zh ? '开始' : 'Start' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.ai-backdrop { position: fixed; inset: 0; z-index: 1500; display: grid; place-items: center; padding: 16px; background: rgb(0 0 0 / .45); letter-spacing: 0; }
.ai-dialog { width: min(680px, 100%); max-height: calc(100dvh - 32px); display: flex; flex-direction: column; border: 1px solid var(--theme-border-strong); border-radius: 8px; color: var(--theme-text-primary); background: var(--theme-surface-panel-strong-solid); overflow: hidden; }
header, footer { display: flex; align-items: center; gap: 8px; padding: 12px 16px; flex-shrink: 0; }
header { justify-content: space-between; border-bottom: 1px solid var(--theme-border-soft); }
h2 { display: flex; gap: 8px; align-items: center; font-size: 16px; font-weight: 600; min-width: 0; }
.ai-header-actions { display: flex; gap: 4px; flex-shrink: 0; }
.ai-body { padding: 16px; overflow: auto; min-height: 0; display: grid; gap: 12px; }
.batch-tasks { border: 0; min-width: 0; padding: 0; }
.batch-tasks legend { font-size: 13px; color: var(--theme-text-secondary); }
.batch-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 0; border-bottom: 1px solid var(--theme-border-soft); }
.batch-row label { display: flex; align-items: center; gap: 8px; }
.batch-row span { font-size: 13px; }
.batch-row p { flex-basis: 100%; }
.batch-results { display: flex; flex-wrap: wrap; gap: 8px; }
.ai-selection-toolbar { display: flex; gap: 12px; align-items: center; }
.ai-selection-toolbar > label { display: flex; gap: 6px; align-items: center; }
input[type=search], select, button { border: 1px solid var(--theme-border-soft); border-radius: 6px; background: var(--theme-surface-card); color: var(--theme-text-primary); padding: 8px; min-width: 0; font-size: 13px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
button:disabled { opacity: .45; cursor: not-allowed; }
.ai-organ-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 12px; max-height: 260px; overflow: auto; }
.ai-organ-list label { display: flex; gap: 8px; align-items: center; min-height: 38px; font-size: 13px; min-width: 0; }
.ai-organ-list input { flex: 0 0 auto; accent-color: var(--theme-accent); }
.ai-organ-list span, p { overflow-wrap: anywhere; }
.ai-count, p { font-size: 12px; color: var(--theme-text-secondary); }
.ai-result { border-top: 1px solid var(--theme-border-soft); padding-top: 12px; display: grid; gap: 6px; font-size: 13px; }
.renal-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.history-picker { display: grid; gap: 4px; font-size: 13px; }
.renal-table th, .renal-table td { padding: 6px 2px; text-align: start; border-bottom: 1px solid var(--theme-border-soft); }
.renal-table label { display: inline-flex; align-items: center; gap: 4px; }
.renal-actions { display: flex; flex-wrap: wrap; gap: 8px; }
footer { border-top: 1px solid var(--theme-border-soft); flex-wrap: wrap; justify-content: flex-end; }
@media (max-width: 520px) { .ai-organ-list { grid-template-columns: minmax(0, 1fr); } .ai-selection-toolbar { flex-wrap: wrap; } }
</style>
