import { effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { setApiBaseURL, getApiBaseURL } from '../../../services/apiBase'
import type { ViewerTabItem } from '../../../types/viewer'
import { useFusionRegistrationImport } from './useFusionRegistrationImport'

const sidecar = {format:'DicomVisionFusionRegistration'}
const legacy = {...sidecar, version:1}
const current = {...sidecar, version:2}
const file = (body:unknown) => ({text:async () => JSON.stringify(body)})

function setup() {
  const scope=effectScope()
  const tab=ref({
    key:'first', viewType:'PETCTFusion', viewId:'v', seriesId:'ct',
    fusionSeriesIds:{ctSeriesId:'ct', petSeriesId:'pet'},
    fusionViewIds:{'fusion-overlay-ax':'overlay'}
  } as ViewerTabItem)
  const load=vi.fn(), confirm=vi.fn(()=>false), invalid=vi.fn()
  const begin=scope.run(()=>useFusionRegistrationImport(()=>tab.value,confirm,load,invalid))!
  return {scope,tab,load,confirm,invalid,begin}
}

it('asks before applying an older registration and sends current files directly', async () => {
  const {scope,load,confirm,invalid,begin}=setup()
  try {
    await begin()!(file(sidecar))
    expect(confirm).toHaveBeenCalledOnce()
    expect(load).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await begin()!(file(legacy))
    await begin()!(file(current))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(load.mock.calls).toEqual([[legacy],[current]])
    await begin()!({text:async () => '['})
    await begin()!(file(null))
    expect(invalid).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenCalledTimes(2)
  } finally {scope.stop()}
})

it('drops a pending registration when the fusion pair or active view changes', async () => {
  const {scope,tab,load,confirm,invalid,begin}=setup()
  try {
    const old=begin()!
    tab.value.key='other'
    tab.value.key='first'
    await old(file(legacy))
    await begin()!({text:async () => {
      tab.value.fusionSeriesIds!.petSeriesId='new'
      return JSON.stringify(current)
    }})
    await begin()!({text:async () => {
      tab.value.fusionViewIds!['fusion-overlay-ax']='recreated'
      throw new Error('File no longer available')
    }})
    const earlier=begin()!, latest=begin()!
    await earlier(file(legacy))
    await latest(null)
    const opened=begin()!
    scope.stop()
    await opened(file(current))
    expect(confirm).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(invalid).not.toHaveBeenCalled()
  } finally {scope.stop()}
})

it('discards a file picked for an earlier server even when its URL is back', async () => {
  const { scope, load, invalid, begin } = setup()
  const url = getApiBaseURL()
  try {
    await begin()!({ text: async () => {
      setApiBaseURL('http://127.0.0.1:29997/api/v1')
      setApiBaseURL(url)
      return JSON.stringify(current)
    } })
    expect(load).not.toHaveBeenCalled()
    expect(invalid).not.toHaveBeenCalled()
  } finally { setApiBaseURL(url); scope.stop() }
})
