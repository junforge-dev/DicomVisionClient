import { effectScope, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceKeyResponse } from '@shared/generated/backendApi'
import { setCtAiEnabled } from '../ui/ctAiPreference'
import { ctBatchNextTasks, useCtTaskBatch, type CtBatchTask } from './useCtTaskBatch'

const key:SourceKeyResponse = {workspace_id:'w',series_id:'ct',phase_id:null,data_revision:'r'}
function setup() {
  const scope = effectScope(), source = ref({...key})
  let resolve!: (receipt:string) => void, reject!: (e:Error) => void
  const run = vi.fn((_t:CtBatchTask, _s:typeof key, _a:AbortSignal) =>
    new Promise<string>((yes,no) => {resolve=yes;reject=no}))
  const state = scope.run(() => useCtTaskBatch({source:()=>source.value, run}))!
  return {scope, run, state, source, finish:(id='receipt')=>resolve(id), fail:(code:string)=>reject(new Error(code))}
}
beforeEach(()=>setCtAiEnabled(true))
afterEach(()=>setCtAiEnabled(false))

it('retries only selected failed/cancelled tasks, otherwise reruns in selection order',()=>{
  const chosen = ['renal_cysts','nodules'] as const
  expect(ctBatchNextTasks(chosen,{renal_cysts:'completed',nodules:'failed'})).toEqual(['nodules'])
  expect(ctBatchNextTasks(chosen,{renal_cysts:'cancelled',nodules:'completed'})).toEqual(['renal_cysts'])
  expect(ctBatchNextTasks(chosen,{renal_cysts:'completed',nodules:'completed'})).toEqual(chosen)
  expect(ctBatchNextTasks(['nodules'],{renal_cysts:'failed'})).toEqual(['nodules'])
})

it('serializes distinct tasks on a captured source and retains a first-task model failure', async()=>{
  const {scope,state,run,finish,fail} = setup()
  try {
    const done = state.start(['renal_cysts','nodules','renal_cysts'])
    await state.start(['nodules'])
    expect(run.mock.calls.map(c=>c[0])).toEqual(['renal_cysts'])
    expect(state.states.value).toEqual({renal_cysts:'running',nodules:'queued'})
    fail('model-unavailable')
    await Promise.resolve()
    expect(run.mock.calls.map(c=>c[0])).toEqual(['renal_cysts','nodules'])
    expect(run.mock.calls[1][1]).toEqual(key)
  finish('nodule-run'); await done
    expect(state.states.value).toEqual({renal_cysts:'failed',nodules:'completed'})
  expect(state.resultIds.value).toEqual({nodules:'nodule-run'})
    expect(state.errors.value).toEqual({renal_cysts:'model-unavailable'})
  } finally {scope.stop()}
})
it.each(['cancel','off','switch-back','dispose','invalidate'])('ignores a late success after %s',async action=>{
  const {scope,state,run,finish,source} = setup()
  const done = state.start(['nodules','renal_cysts'])
  if(action==='off') {setCtAiEnabled(false);setCtAiEnabled(true)}
  if(action==='switch-back') {source.value={...key,series_id:'other'};source.value={...key}}
  if(action==='dispose') scope.stop()
  if(action==='cancel') state.cancel()
  if(action==='invalidate') state.invalidate()
  expect(run.mock.calls[0][2].aborted).toBe(true)
  finish(); await done
  expect(run).toHaveBeenCalledTimes(1)
  expect(state.states.value).toEqual(['cancel','switch-back'].includes(action) ? {nodules:'cancelled',renal_cysts:'cancelled'} : {})
  expect(state.busy.value).toBe(false)
  scope.stop()
})
it('restores terminal status only for the original group without restarting it', async()=>{
  const {scope,state,run,finish,source} = setup()
  const done = state.start(['nodules'])
  finish(); await done
  source.value = {...key, data_revision:'other'}
  expect(state.states.value).toEqual({})
  source.value = {...key}
  expect(state.states.value).toEqual({nodules:'completed'})
  const next = state.start(['renal_cysts'])
  finish(); await next
  expect(state.states.value).toEqual({nodules:'completed',renal_cysts:'completed'})
  state.invalidate()
  source.value = {...key, data_revision:'other'}
  source.value = {...key}
  expect(state.states.value).toEqual({})
  expect(state.resultIds.value).toEqual({})
  expect(run).toHaveBeenCalledTimes(2)
  scope.stop()
})
it.each(['start-uncertain','source-not-current','cleanup-pending'])('does not dispatch the next task after %s',async code=>{
  const {scope,state,run,fail} = setup()
  const done = state.start(['renal_cysts','nodules'])
  fail(code); await done
  expect(state.states.value).toEqual({renal_cysts:'failed',nodules:'cancelled'})
  expect(run).toHaveBeenCalledTimes(1)
  scope.stop()
})
