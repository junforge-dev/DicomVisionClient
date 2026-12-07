import {shallowRef} from 'vue'
import type {PathEdit,PathEditState,WorkspaceDraft} from './cprCollection'

// Path arrays and inactive drafts are replaced, not mutated. Snapshots share unchanged geometry.
function sameEdit(before:PathEditState,after:PathEditState){
  const a=before.query,b=after.query
  return a.pathId===b.pathId && before.name===after.name && before.others===after.others && before.order===after.order &&
    before.crossWidthMm===after.crossWidthMm && before.intervalMm?.[0]===after.intervalMm?.[0] && before.intervalMm?.[1]===after.intervalMm?.[1] &&
    a.widthMm===b.widthMm && a.stepMm===b.stepMm && a.thicknessMm===b.thicknessMm && a.projection===b.projection && a.angleRadians===b.angleRadians &&
    (a.points===b.points || a.points.length===b.points.length && a.points.every((p,i)=>p.every((v,j)=>Math.abs(v-b.points[i][j])<1e-7)))
}
export function useCprPathEdits(read:()=>PathEditState,restore:(s:PathEditState)=>void,initial?:WorkspaceDraft['edits']){
  const undoSteps=shallowRef<PathEdit[]>(initial?.undo??[]),redoSteps=shallowRef<PathEdit[]>(initial?.redo??[])
  const revisions=new Map<string,number>(initial?.revisions)
  let gesture:PathEditState|undefined
  function finish(before:PathEditState){
    const after=read()
    if(sameEdit(before,after)){
      if(before.query.pathRevision!==after.query.pathRevision)restore(before)
      return
    }
    undoSteps.value=[...undoSteps.value.slice(-99),{before,after}];redoSteps.value=[]
  }
  function replay(forward:boolean){
    const from=forward?redoSteps:undoSteps,to=forward?undoSteps:redoSteps,item=from.value.at(-1)
    if(!gesture && item){
      restore(forward?item.after:item.before)
      from.value=from.value.slice(0,-1);to.value=[...to.value,item]
    }
  }
  return {undoSteps,redoSteps,replay,
    change(apply:()=>void){const before=read();apply();finish(before)},
    beginGesture(){gesture??=read()},
    endGesture(cancel=false){const before=gesture;gesture=undefined;if(before)(cancel?restore:finish)(before)},
    nextRevision(id:string,current:number){const n=Math.max(current,revisions.get(id)??0)+1;revisions.set(id,n);return n},
    snapshot(){return {undo:undoSteps.value,redo:redoSteps.value,revisions:[...revisions]}},
    clear(){undoSteps.value=[];redoSteps.value=[];revisions.clear();gesture=undefined},
  }
}
