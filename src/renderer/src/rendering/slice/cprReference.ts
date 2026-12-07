import { shallowReactive } from 'vue'
import { api } from '../../services/api'
import { LatestSliceQueue, type SliceCache } from './cache'
import { decodeHttpSlice, type Point3, type SliceFrame } from './protocol'

export function referenceNavigator(base: SliceFrame, cache: SliceCache, initialCenter?: Point3) {
  const {viewId,dataVersion,frameId,metadata} = base.header
  const state = shallowReactive({ frame: undefined as SliceFrame|undefined, pending:false, requested:0, error:'' })
  let anchor = initialCenter
  type Target = { offset:number; anchorPatient?:Point3 }
  const queue = new LatestSliceQueue<Target>(cache, async (target,generation) => {
    const requestId = 'reference:'+viewId+':'+generation
    const response = await api.post<ArrayBuffer>('/view/cpr/reference', {
      ...target, viewId,dataVersion,requestId,generation,mprRevision:metadata.mprRevision
    }, {responseType:'arraybuffer'})
    const frame=decodeHttpSlice(response.data), h=frame.header, ref=h.metadata.cprReference
    if (h.viewId!==viewId || h.dataVersion!==dataVersion || h.requestId!==requestId || h.generation!==generation ||
        !h.geometry.patientToPixel || !ref || ![ref.minOffset,ref.maxOffset,ref.offset].every(Number.isSafeInteger) ||
        ref.minOffset>ref.maxOffset || ref.offset!==Math.min(ref.maxOffset,Math.max(ref.minOffset,target.offset)) ||
        !Number.isFinite(ref.spacingMm) || ref.spacingMm<=0 || !Array.isArray(ref.centerPatient) ||
        ref.centerPatient.length!==3 || !ref.centerPatient.every(Number.isFinite)) throw new Error('Invalid CPR reference plane')
    return frame
  }, frame=>{
    state.frame=frame; state.requested=frame.header.metadata.cprReference!.offset; state.pending=false
  }, error=>{
    state.error=error instanceof Error ? error.message : String(error)
    state.pending=false
  })
  function request(offset:number) {
    state.pending=true; state.requested=offset; state.error=''
    const target={offset,anchorPatient:anchor}
    queue.request(JSON.stringify([viewId,dataVersion,frameId,target]),target)
  }
  return {
    state,
    open() { if (!state.frame && !state.pending) request(0) },
    go(offset:number) {
      const ref=state.frame?.header.metadata.cprReference
      if (!ref) return
      const target=Math.max(ref.minOffset,Math.min(ref.maxOffset,Math.round(offset)))
      if (target!==state.requested || state.error) request(target)
    },
    locate(center?:Point3, defer=false) {
      anchor=center
      if(!defer){ request(0);return }
      // Hidden panes keep their physical target; an older response must not
      // overwrite it while waiting for the pane to become visible again.
      queue.invalidate()
      Object.assign(state,{frame:undefined,requested:0,pending:false,error:''})
    },
    center() { return state.frame?.header.metadata.cprReference?.centerPatient ?? anchor },
    // A reference image is centered in-plane for display. Switching orientation
    // must retain the patient's navigation point, not this recentered image origin.
    location() {
      const f=state.frame,ref=f?.header.metadata.cprReference
      if(!f || !ref) return anchor
      if(!anchor || ref.offset!==0) return ref.centerPatient
      const m=f.header.geometry.pixelToPatient
      if(!m) return ref.centerPatient
      const [x,y,z]=anchor,c=ref.centerPatient
      const nx=m[0][2],ny=m[1][2],nz=m[2][2]
      const depth=nx*(c[0]-x)+ny*(c[1]-y)+nz*(c[2]-z)
      return [x+nx*depth,y+ny*depth,z+nz*depth] as Point3
    },
    dispose() { queue.dispose() }
  }
}
