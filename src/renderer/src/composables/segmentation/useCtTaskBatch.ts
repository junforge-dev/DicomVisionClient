import { computed, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue'
import type { SourceKeyResponse } from '@shared/generated/backendApi'
import { localAiReason } from '../../services/localAi'
import { sourceIdentity } from '../../rendering/segmentation/maskFrames'
import { ctAiEnabled } from '../ui/ctAiPreference'

export type CtBatchTask = 'nodules' | 'renal_cysts'
type TaskState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
type ByTask<T> = Partial<Record<CtBatchTask,T>>
const group = () => ({states:shallowRef<ByTask<TaskState>>({}),errors:shallowRef<ByTask<string>>({}),
  resultIds:shallowRef<ByTask<string>>({})})

export function ctBatchNextTasks(selected:readonly CtBatchTask[], states:ByTask<TaskState>): CtBatchTask[] {
  const retry = selected.filter(t => states[t] === 'failed' || states[t] === 'cancelled')
  return retry.length ? retry : [...selected]
}

// These failures belong to a single model. An unknown admission, cleanup, or
// transport outcome is not permission to start another worker.
const independentFailure = new Set([
  'not_probed','not-configured','local_ai_not_ready','runtime-unavailable','model-unavailable',
  'python_unavailable','runtime_unavailable','model_unavailable','device-unavailable','device_unavailable',
  'invalid-organs','invalid_organs','select-organs','incompatible_api','inference_failed','invalid_result',
  'out_of_memory','job-failed','worker_timeout','nodule-runtime-unavailable','nodule-worker-failed',
  'nodule-invalid-result','nodule-history-limit','nodule-volume-limit'
])

export function useCtTaskBatch(options: {
  source: () => SourceKeyResponse | null
  context?: () => string | null
  run: (task:CtBatchTask, source:SourceKeyResponse, signal:AbortSignal) => Promise<string>
}) {
  const groups = new Map<string,ReturnType<typeof group>>()
  const visible = shallowRef(group())
  const busy = ref(false)
  let owner:{controller:AbortController,record:ReturnType<typeof group>} | null = null, disposed = false
  function cancelQueued({states}:ReturnType<typeof group>) {
    const next = {...states.value}
    for (const task of ['nodules','renal_cysts'] as const) if (next[task] === 'queued') next[task] = 'cancelled'
    states.value = next
  }
  function cancel() { if (owner) { cancelQueued(owner.record); owner.controller.abort() } }
  function invalidate() { cancel(); groups.clear(); visible.value = group() }
  const currentKey = () => {
    const src = options.source()
    return src && JSON.stringify([sourceIdentity(src),options.context?.() ?? null])
  }
  watch(currentKey, key => { cancel(); visible.value = (key && groups.get(key)) || group() }, {flush:'sync'})
  watch(ctAiEnabled, enabled => { if (!enabled) invalidate() }, {flush:'sync'})
  onScopeDispose(() => {disposed = true; invalidate()})

  async function start(selection:readonly CtBatchTask[]) {
    const source = options.source(), tasks = [...new Set(selection)]
    if (disposed || owner || !ctAiEnabled.value || !source || !tasks.length ||
        tasks.some(t => t !== 'nodules' && t !== 'renal_cysts')) return
    const snapshot = Object.freeze({...source}), key = currentKey()
    if (!key) return
    const record = visible.value, {states,errors} = record
    // Keep only task status and opaque result IDs, not the images or reports.
    groups.delete(key); groups.set(key,record)
    if (groups.size > 32) groups.delete(groups.keys().next().value!)
    const run = new AbortController()
    owner = {controller:run,record}; busy.value = true
    const clean = {...errors.value}, ids = {...record.resultIds.value}
    for (const t of tasks) { delete clean[t]; delete ids[t] }
    record.resultIds.value = ids
    errors.value = clean; states.value = {...states.value,...Object.fromEntries(tasks.map(t => [t,'queued']))}
    const current = () => !run.signal.aborted && !disposed && ctAiEnabled.value && key === currentKey()
    try {
      for (const task of tasks) {
        if (!current()) break
        states.value = {...states.value, [task]:'running'}
        try {
          const id = await options.run(task,snapshot,run.signal)
          if (current()) {
            if (!id) throw new Error('invalid_result')
            record.resultIds.value = {...record.resultIds.value, [task]:id}
            states.value = {...states.value, [task]:'completed'}
          }
        } catch (e) {
          if (!current()) break
          const reason = localAiReason(e)
          errors.value = {...errors.value, [task]:reason}
          states.value = {...states.value, [task]:'failed'}
          if (!independentFailure.has(reason)) break
        }
      }
    } finally {
      cancelQueued(record)
      if (run.signal.aborted) for (const task of tasks)
        if (states.value[task] === 'running') states.value = {...states.value,[task]:'cancelled'}
      owner = null; busy.value = false
    }
  }
  return {start,cancel,invalidate,busy:readonly(busy),states:computed(()=>visible.value.states.value),
    errors:computed(()=>visible.value.errors.value),resultIds:computed(()=>visible.value.resultIds.value)}
}
