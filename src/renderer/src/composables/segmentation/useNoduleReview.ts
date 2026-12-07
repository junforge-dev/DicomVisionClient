import { computed, ref, shallowReactive, type Ref } from 'vue'
import type { NoduleDetectionReport } from '@shared/generated/backendApi'
import type { NoduleReviewSnapshot } from '../../rendering/segmentation/noduleReviewFile'

type Review = 'pending' | 'accepted' | 'dismissed'
type Entry = { report:NoduleDetectionReport; receivedAt:number; decisions:Ref<Review[]>; restored:boolean }
export function useNoduleReview() {
  const history = shallowReactive(new Map<string, Entry>())
  const inactive = new Map<string, {runs: Map<string, Entry>; selected: string; index: number; visible: boolean}>()
  const source = ref<string | null>(null)
  const count = ref(0)
  const selected = ref(''), candidateIndex = ref(0), showCandidate = ref(true)
  const detection = computed(() => history.get(selected.value)?.report ?? null)
  const restoredRun = computed(() => history.get(selected.value)?.restored === true)
  const runOptions = computed(() => Array.from(history, ([id,entry]) => ({id, receivedAt:entry.receivedAt})))
  const detectionRuns = computed(() => runOptions.value.map(run => run.id))
  const hasLiveRun = (id:string) => history.get(id)?.restored === false
  const candidateReview = computed(() => history.get(selected.value)?.decisions.value[candidateIndex.value] ?? 'pending')
  const full = computed(() => count.value >= 32)
  const canClearInactive = computed(() => source.value !== null && full.value && count.value > history.size)
  function selectDetection(id:string) {
    if (!history.has(id)) return
    selected.value = id; candidateIndex.value = 0; showCandidate.value = true
  }
  function record(report:NoduleDetectionReport) {
    if (source.value === null) throw new Error('source-not-current')
    if (history.has(report.run_id) || full.value) throw new Error('nodule-history-limit')
    history.set(report.run_id,{report,receivedAt:Date.now(),decisions:ref([]),restored:false})
    count.value++
    selectDetection(report.run_id)
  }
  function resetVisible() {
    history.clear(); selected.value = ''; candidateIndex.value = 0; showCandidate.value = true
  }
  function bind(key:string | null) {
    if (source.value === key) return
    if (source.value !== null && history.size) inactive.set(source.value, {
      runs:new Map(history), selected:selected.value, index:candidateIndex.value, visible:showCandidate.value
    })
    resetVisible()
    source.value = key
    if (key === null) return
    const previous = inactive.get(key)
    if (previous) {
      inactive.delete(key)
      for (const [id, entry] of previous.runs) history.set(id,entry)
      selected.value = previous.selected; candidateIndex.value = previous.index; showCandidate.value = previous.visible
    }
  }
  const boundTo = (key:string) => source.value === key
  function clearInactive() {
    if (!canClearInactive.value) return
    inactive.clear(); count.value = history.size
  }
  function clear() { source.value = null; resetVisible(); inactive.clear(); count.value = 0 }
  function remove() {
    if (history.delete(selected.value)) count.value--
    const id = detectionRuns.value.at(-1)
    if (id) selectDetection(id); else resetVisible()
  }
  function reviewCandidate(decision:Review) {
    const entry = history.get(selected.value)
    if (entry?.report.candidates[candidateIndex.value]) entry.decisions.value[candidateIndex.value] = decision
  }
  function snapshot(): NoduleReviewSnapshot {
    return {runs:Array.from(history.values(), ({report,receivedAt,decisions}) => ({
      report,receivedAt,decisions:report.candidates.map((_,i)=>decisions.value[i] ?? 'pending')
    })), selected:selected.value, index:candidateIndex.value, visible:showCandidate.value}
  }
  function restore(saved:NoduleReviewSnapshot) {
    if (!source.value || history.size) throw new Error('review-not-empty')
    if (count.value + saved.runs.length > 32) throw new Error('nodule-history-limit')
    for (const run of saved.runs)
      history.set(run.report.run_id,{report:run.report,receivedAt:run.receivedAt,decisions:ref(run.decisions),restored:true})
    count.value += saved.runs.length
    selected.value=saved.selected; candidateIndex.value=saved.index; showCandidate.value=saved.visible
  }
  return {detection, detectionRuns, runOptions, restoredRun, hasLiveRun, boundTo, selectDetection, reviewCandidate, candidateReview,
    showCandidate, candidateIndex, record, bind, clear, remove, full, canClearInactive, clearInactive,snapshot,restore}
}
