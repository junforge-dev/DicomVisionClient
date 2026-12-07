import { computed, effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { QaWaterAnalysis, ViewerTabItem } from '../../../types/viewer'
import { useWorkspaceQaWaterAnalysis } from './useWorkspaceQaWaterAnalysis'
import { writeWaterSnapshot,forgetWaterSnapshot } from '../../qa/waterSnapshotStore'

const { analyze } = vi.hoisted(() => ({ analyze: vi.fn() }))
vi.mock('../../qa/waterPhantomQa', () => ({ analyzeWaterPhantomView: analyze }))

describe('phantom QA task ownership', () => {
  it('does not install a forgotten layout when resampling returns late', async () => {
    const fp = 'c'.repeat(64), target = {seriesId:'series',sopInstanceUid:'instance',index:0}
    writeWaterSnapshot(fp,{geometry:null,selected:'center',placements:[{id:'center',diameterMm:8,center:[15,25]}]})
    const roi = {id:'center',kind:'water',sourceCenter:[10,20],sourceRadii:[4,4]}
    const automatic = {viewId:'v',source:'frame',viewportKey:'single',status:'ready',rois:[roi],
      sample:{sourceFingerprint:fp,sourceSlice:target,index:0,spacingXY:[1,1]}}
    let release!:()=>void
    analyze.mockReset().mockResolvedValueOnce(automatic).mockImplementationOnce(()=>new Promise(resolve=>{
      release=()=>resolve({...automatic,rois:[{...roi,sourceCenter:[15,25]}]})
    }))
    const scope = effectScope()
    try {
      const state = scope.run(()=>useWorkspaceQaWaterAnalysis({
        activeOperation:ref('stack:qa:water-phantom'),
        activeTab:ref({key:'stack',viewId:'v',viewType:'Stack',imageSrc:'frame',sliceLabel:'1/1'} as ViewerTabItem),
        qaWaterMetrics:computed(()=>[{key:'accuracy',label:'Accuracy',enabled:true}])
      }))!
      await flushPromises()
      expect(analyze).toHaveBeenCalledTimes(2)
      forgetWaterSnapshot(fp)
      release()
      await flushPromises()
      expect(state.qaWaterAnalysis.value?.rois[0].sourceCenter).toEqual([10,20])
      expect(state.waterGeometry.value?.hasEdits).toBe(false)
    } finally { scope.stop(); forgetWaterSnapshot(fp) }
  })
  it('samples only the newest pending image and never starts pending work after disposal', async () => {
    const op = ref('stack:qa:water-phantom')
    const tab = ref({key:'stack', viewId:'v', viewType:'Stack', imageSrc:'first'} as ViewerTabItem)
    const releases: (() => void)[] = []
    analyze.mockReset().mockImplementation((_view, _port, _metrics, source) => new Promise(resolve => {
      releases.push(() => resolve({viewId:'v', viewportKey:'single', status:'ready', rois:[], source}))
    }))
    const scope = effectScope()
    try {
      const state = scope.run(() => useWorkspaceQaWaterAnalysis({
        activeOperation:op, activeTab:tab,
        qaWaterMetrics:computed(() => [{key:'accuracy', label:'Accuracy', enabled:true}])
      }))!
      await flushPromises()
      for (const imageSrc of ['second','third','fourth']) {
        tab.value = {...tab.value,imageSrc}
        await nextTick()
        await flushPromises()
      }
      const sources = () => analyze.mock.calls.map(call => call[3])
      expect(sources()).toEqual(['first'])
      releases.shift()!()
      await flushPromises()
      expect(sources()).toEqual(['first','fourth'])
      expect(state.qaWaterAnalysis.value?.status).toBe('loading')
      releases.shift()!()
      await flushPromises()
      expect(state.qaWaterAnalysis.value?.source).toBe('fourth')
      for (const imageSrc of ['fifth','sixth','fourth']) {
        tab.value = {...tab.value,imageSrc}
        await nextTick()
        await flushPromises()
      }
      expect(state.qaWaterAnalysis.value?.source).toBe('fourth')
      releases.shift()!()
      await flushPromises()
      expect(sources()).toEqual(['first','fourth','fifth'])
      for (const imageSrc of ['seventh','eighth']) {
        tab.value = {...tab.value,imageSrc}
        await nextTick()
        await flushPromises()
      }
      scope.stop()
      releases.shift()!()
      await flushPromises()
      expect(sources()).toEqual(['first','fourth','fifth','seventh'])
    } finally { scope.stop() }
  })
  it('does not let a late water result overwrite an air result or seed its cache', async () => {
    const op = ref('stack:qa:water-phantom')
    const tab = ref({ key:'stack', viewId:'v', viewType:'Stack', imageSrc:'slice:v:first' } as ViewerTabItem)
    let finish!: (result: QaWaterAnalysis) => void
    const result = {viewId:'v', viewportKey:'single', status:'ready', rois:[]} as const
    analyze.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue({...result, source:'air-result'})
    const scope = effectScope()
    try {
      const state = scope.run(() => useWorkspaceQaWaterAnalysis({
        activeOperation:op, activeTab:tab,
        qaWaterMetrics:computed(() => [{key:'accuracy', label:'Accuracy', enabled:true}])
      }))!
      await flushPromises()
      expect(analyze).toHaveBeenCalledWith('v', 'single', ['accuracy'], 'slice:v:first')
      op.value = 'stack:qa:external-air'
      await nextTick()
      await flushPromises()
      finish({...result, rois:[], source:'late-water'})
      await flushPromises()
      expect(analyze).toHaveBeenLastCalledWith('v', 'single', ['air'], 'slice:v:first')
      expect(state.qaWaterAnalysis.value?.source).toBe('air-result')
      op.value = 'stack:qa:water-phantom'
      await nextTick()
      await flushPromises()
      expect(analyze).toHaveBeenCalledTimes(3)
    } finally { scope.stop() }
  })
})
