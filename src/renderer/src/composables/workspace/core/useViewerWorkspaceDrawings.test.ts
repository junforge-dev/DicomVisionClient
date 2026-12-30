import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { viewerRuntime } from '../../../platform/runtime'
import type { ViewerTabItem } from '../../../types/viewer'
import { registerPresentedExportPane, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import * as socket from '../../../services/socket'
import * as api from '../../../services/typedApi'
import { useViewerWorkspace } from './useViewerWorkspace'

afterEach(() => { vi.restoreAllMocks() })

const valid = {mode:'remote', frameId:'draw-1', dataVersion:'patient-series-1', supportsFrameCheck:true} as const
const line = { viewportKey: 'single', toolType:'line' as const, measurementId:'new', points:[{x:.2,y:.5},{x:.8,y:.5}] }

function mountViewer(frame: PresentedFrameIdentity | null, plane = 'single') {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081' })
  const unchecked = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
  let ws!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { ws = useViewerWorkspace(); return () => null } }))
  const mpr = plane !== 'single'
  ws.viewerTabs.value = [{
    key:'owner',seriesId:'s',seriesTitle:'CT',title:'study',viewType:mpr?'MPR':'Stack',viewId:mpr?'':'v',
    cornerInfo:{ topLeft:[],topRight:[],bottomLeft:[],bottomRight:[] },windowLabel:'W 400 L 40',
    orientation:{top:null,right:null,bottom:null,left:null,volumeQuaternion:null},
    transformState:{rotationDegrees:0,horFlip:false,verFlip:false,zoom:1,offsetX:0,offsetY:0},pseudocolorPreset:'bw',
    imageSrc: 'blob:loaded', sliceLabel:'3 / 5',
    measurements:[{ ...line, measurementId: 'old', labelLines:['12 mm'] }],
    viewportViewIds:mpr ? { [plane]:'v' } : undefined,
    viewportSliceLabels:{ [plane]:'3 / 5' }
  } satisfies ViewerTabItem]
  ws.activeTabKey.value = 'owner'
  ws.setActiveViewportKey(plane)
  const unregister = registerPresentedExportPane({
    matches:(view, key)=> view==='v' && key===plane,
    readIdentity:() => frame,
    read:()=>null, readNumericCorners:()=>null
  })
  return { ws, unchecked, dispose() { unregister(); wrapper.unmount() } }
}

describe('remote drawing frame ownership', () => {
  it.each(['ok', 'before post', 'after post', 'frame', 'view', 'pane', 'missing', 'denied', 'unknown'] as const)(
    'verifies the captured frame before submitting and displaying MTF (%s)', async mode => {
      const source = { ...valid, frameId: 'draw-1' }
      const { ws, dispose } = mountViewer(source)
      const submit = vi.spyOn(api, 'postApi').mockImplementation(async () => {
        if (mode === 'after post') source.frameId = 'later'
        if (mode === 'denied' || mode === 'unknown') throw { response: { data: {
          detail: { code: mode === 'denied' ? 'displayed-frame-changed' : 'example/subject/path',
            message: 'example/subject/path', suggestion: 'example/subject/path' }
        } } }
        return {
          viewId: mode === 'view' ? 'other' : 'v',
          frameId: mode === 'missing' ? undefined : mode === 'frame' ? 'other' : 'draw-1',
          viewportKey: mode === 'pane' ? 'other' : 'single',
          metrics: { sampleCount: 24 }, curve: [], points: line.points
        } as never
      })
      try {
        ws.connectionState.value = 'connected'
        const job = ws.handleMtfCommit({ viewportKey: 'single', points: line.points, mtfId: 'mtf' })
        if (mode === 'before post') source.frameId = 'later'
        await job
        if (mode === 'before post') expect(submit).not.toHaveBeenCalled()
        else expect(submit).toHaveBeenCalledWith(
          'AnalyzeMtfApiV1ViewMtfAnalyzePost', expect.objectContaining({ viewId: 'v', expectedFrameId: 'draw-1' }),
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
        const result = ws.viewerTabs.value[0]?.mtfState?.items[0]
        if (mode === 'ok') expect(result).toMatchObject({ mtfId: 'mtf', status: 'ready', metrics: { sampleCount: 24 } })
        else if (mode === 'unknown') {
          expect(result?.errorMessage).toBeTruthy()
          expect(JSON.stringify(result)).not.toContain('example/subject/path')
        } else {
          expect(result).toBeUndefined()
          expect(ws.statusToast.value?.tone).toBe('warning')
        }
      } finally { dispose() }
    })

  it.each([null, { ...valid, supportsFrameCheck: false }])('refuses a missing or unchecked frame before changing local overlays %j', frame => {
    const { ws, unchecked, dispose } = mountViewer(frame)
    try {
      ws.handleMeasurementCreate(line)
      ws.handleMeasurementDelete({viewportKey:'single',measurementId:'old'})
      ws.handleAnnotationOperation({viewportKey:'single',annotationId:'arrow',actionType:'end',points:line.points})
      expect(unchecked).not.toHaveBeenCalled()
      expect(ws.viewerTabs.value[0]?.measurements?.map(m=>m.measurementId)).toEqual(['old'])
      expect(ws.statusToast.value).toBeTruthy()
    } finally { dispose() }
  })

  it.each(['accepted','changed','unconfirmed','missing','failure'] as const)(
    'releases unconfirmed local measurement edits on %s without forwarding UI callbacks', async result => {
      const checked = vi.spyOn(socket, 'emitCheckedDrawing')
      if (result === 'failure') checked.mockRejectedValue(new Error('offline'))
      else checked.mockResolvedValue(result === 'missing' ? 'changed' : result)
      const { ws, dispose } = mountViewer(result === 'missing' ? null : valid)
      const onUnconfirmed = vi.fn()
      try {
        ws.handleMeasurementCreate({ ...line, onUnconfirmed })
        await flushPromises()
        expect(onUnconfirmed).toHaveBeenCalledTimes(result === 'accepted' ? 0 : 1)
        expect(checked).toHaveBeenCalledTimes(result === 'missing' ? 0 : 1)
        if (checked.mock.calls.length) expect(checked.mock.calls[0][0]).not.toHaveProperty('onUnconfirmed')
        expect(ws.viewerTabs.value[0]?.measurements?.map(m => m.measurementId)).toEqual(['old'])
      } finally { dispose() }
    })

  it.each(['single','mpr-ax'])('keeps the last confirmed overlays on a rejected edit to %s', async plane => {
    const checked = vi.spyOn(socket, 'emitCheckedDrawing').mockResolvedValue('changed')
    const { ws, unchecked, dispose } = mountViewer(valid, plane)
    try {
      const draw = { ...line, viewportKey:plane }
      ws.handleMeasurementDraft({ ...draw, phase:'move' })
      ws.handleMeasurementCreate(draw)
      ws.handleMeasurementDelete({ viewportKey:plane,measurementId:'old' })
      ws.handleAnnotationOperation({ viewportKey:plane,annotationId:'arrow',actionType:'end',points:line.points })
      await flushPromises()
      expect(unchecked).not.toHaveBeenCalled()
      expect(checked).toHaveBeenCalledTimes(4)
      for (const [wire, id] of checked.mock.calls) {
        expect(wire).toMatchObject({viewId:'v',viewportKey:plane})
        expect(id).toBe('draw-1')
      }
      expect(ws.viewerTabs.value[0]?.measurements?.map(m=>m.measurementId)).toEqual(['old'])
      expect(ws.viewerTabs.value[0]?.viewportMeasurements?.['mpr-ax']).toBeUndefined()
      expect(ws.statusToast.value?.tone).toBe('warning')
    } finally { dispose() }
  })
})
