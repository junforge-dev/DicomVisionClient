import {MAX_COLLECTION_BYTES,readCollection} from './cprCollection'
import type {CprSourceIdentity} from './cprDocument'
import {historyRequest,type MeasuredSection} from './cprSectionHistory'
import {project3} from './geometry'
import {checkedStoredMeasurements,reloadMeasurementScope} from './measurements'
import {measurementFrameKey,measurementSeriesKey,readMeasuredSections} from './measurementStorage'
import type {CprPatientPlane,Point3,SliceFrame,SliceHeader} from './protocol'

const roles=['source','secondary','section'] as const
type Role=typeof roles[number]
type Vector={id:string;tool:'line'|'rect'|'ellipse';points:Point3[];roiCorners?:Point3[]}
export type WorkspacePlane={role:Role;key:string;vectors:Vector[];section?:MeasuredSection;pose?:CprPatientPlane}
type Records=ReturnType<typeof checkedStoredMeasurements>
function check(condition:unknown,message='Invalid CPR workspace measurements'):asserts condition{
  if(!condition)throw new Error(message)
}
function scoped(h:SliceHeader,role:Role){return {...h,metadata:{...h.metadata,viewType:'CPR:'+role}}}
function storeKey(h:SliceHeader,role:Role){
  const key=measurementSeriesKey(scoped(h,role));check(key,'Missing CPR source identity');return key
}
function vector(v:{id:string;tool:string;points:Point3[];roiCorners?:Point3[]}):Vector {
  const pts=(p:unknown,n:number)=>Array.isArray(p) && p.length===n &&
    p.every(x=>Array.isArray(x) && x.length===3 && x.every(Number.isFinite))
  check(v && typeof v.id==='string' && v.id.length>0 && v.id.length<=128 &&
    (v.tool==='line' || v.tool==='rect' || v.tool==='ellipse') && pts(v.points,2) &&
    (v.tool==='line'?v.roiCorners===undefined:pts(v.roiCorners,4)))
  return {id:v.id,tool:v.tool,points:v.points,...(v.roiCorners?{roiCorners:v.roiCorners}:{})}
}
function checkedPlanes(list:WorkspacePlane[]):WorkspacePlane[]{
  check(Array.isArray(list) && list.length<=128)
  const seen=new Set<string>(),ids=new Set<string>()
  let pixels=0,count=0
  for(const p of list){
    check(p && roles.includes(p.role) && typeof p.key==='string' && p.key.length<=4096 && !seen.has(p.key))
    seen.add(p.key)
    const k=JSON.parse(p.key)
    check(Array.isArray(k) && k.length===10 && typeof k[0]==='string' && /^[a-f0-9]{64}$/.test(k[0]) &&
      k[1]==='CPR:'+p.role && [k[6],k[7]].every(x=>Number.isSafeInteger(x) && x>0 && x<=4194304))
    check(p.role==='section'?p.section?.key===p.key && p.section.distance===k[5] && !p.pose:
      p.pose?.width===k[6] && p.pose?.height===k[7] && !p.section)
    check(Array.isArray(p.vectors) && p.vectors.length>0 && (count+=p.vectors.length)<=4096)
    p.vectors=p.vectors.map(v=>{
      const item=vector(v),id=JSON.stringify([p.role,item.id])
      check(!ids.has(id),'Duplicate CPR measurement ID');ids.add(id);return item
    })
    // Each area ROI can dispatch a full frame to the statistics worker on display.
    pixels+=k[6]*k[7]*Math.max(1,p.vectors.filter(v=>v.tool!=='line').length)
    check(pixels<=32*1024*1024,'CPR workspace sampling budget exceeded')
  }
  return list
}

export function exportCprWorkspace(collection:string,h:SliceHeader){
  const document=JSON.parse(collection),book=readCollection(collection,document.source)
  const paths=new Set(book.paths.map(p=>p.pathId))
  const planes=new Map<string,WorkspacePlane>()
  for(const role of roles){
    const scope=storeKey(h,role),sections=role==='section'?readMeasuredSections(scope):[]
    for(const r of checkedStoredMeasurements(scope)){
      check(r.scope==='image' && r.patient && r.layer==='image' && r.frameKey && r.seriesId===scope &&
        r.frameOfReferenceUid===h.geometry.frameOfReferenceUid)
      if(role==='section' && !paths.has(JSON.parse(r.frameKey)[2]) && book.history?.section!==r.frameKey)continue
      let p=planes.get(r.frameKey)
      if(!p){
        p={role,key:r.frameKey,vectors:[]}
        if(role==='section')p.section=sections.find(s=>s.key===r.frameKey)
        else p.pose=r.referencePose
        check(p.pose || p.section,'A measurement has no historical sampling geometry; workspace was not exported')
        planes.set(r.frameKey,p)
      }
      p.vectors.push(vector(r))
    }
  }
  const text=JSON.stringify({format:'DicomVision-CPR-Workspace',version:1,collection:document,
    planes:checkedPlanes([...planes.values()])})
  check(new TextEncoder().encode(text).length<=MAX_COLLECTION_BYTES,'CPR workspace exceeds size limit')
  return text
}

export function openCprFile(text:string,identity:CprSourceIdentity):{book:ReturnType<typeof readCollection>;planes?:WorkspacePlane[]}{
  check(text.length<=MAX_COLLECTION_BYTES,'CPR file exceeds size limit')
  const doc=JSON.parse(text)
  if(doc?.format!=='DicomVision-CPR-Workspace')return {book:readCollection(text,identity),planes:undefined}
  check(doc.version===1,'Unsupported CPR workspace')
  const book=readCollection(JSON.stringify(doc.collection),identity)
  const planes=checkedPlanes(doc.planes)
  const paths=new Set(book.paths.map(p=>p.pathId))
  for(const p of planes)if(p.role==='section')
    check(paths.has(JSON.parse(p.key)[2]) || book.history?.section===p.key,'Unrelated path in CPR workspace')
  for(const [role,key] of Object.entries(book.history??{}))
    check(planes.some(p=>p.role===role && p.key===key),'Missing selected measurement plane in CPR workspace')
  return {book,planes}
}

// Check vectors against the independently sampled frame, not an affine supplied by the file.
export function verifyWorkspacePlane(p:WorkspacePlane,f:SliceFrame,source:SliceHeader){
  const h=scoped(f.header,p.role),g=h.geometry,m=g.patientToPixel
  check(storeKey(h,p.role)===storeKey(source,p.role) && measurementFrameKey(h)===p.key && m,'CPR workspace plane does not match source')
  for(const v of p.vectors){
    check(v.points[0].some((x,i)=>Math.abs(x-v.points[1][i])>1e-8),'Degenerate CPR measurement')
    for(const pt of [...v.points,...(v.roiCorners??[])]){
      const [x,y,z]=project3(m,pt)
      check(Math.abs(z)<1e-4 && x>=-1e-5 && y>=-1e-5 && x<=g.width-1+1e-5 && y<=g.height-1+1e-5,
        'CPR measurement is outside its sampled plane')
    }
    if(v.roiCorners){
      const [a,b,c,d]=v.roiCorners.map(pt=>project3(m,pt)),eps=1e-5
      const cornersAgree=[a,c].every((q,i)=>project3(m,v.points[i]).every((n,j)=>Math.abs(n-q[j])<eps))
      check(cornersAgree && Math.abs(a[0]-c[0])>1e-8 && Math.abs(a[1]-c[1])>1e-8 &&
        Math.abs(a[1]-b[1])+Math.abs(b[0]-c[0])+Math.abs(c[1]-d[1])+Math.abs(d[0]-a[0])<eps,
        'CPR ROI corners do not match its patient rectangle')
    }
  }
}

// Stage every merge before writing. No await between reading current records and committing.
export function mergeWorkspacePlanes(planes:WorkspacePlane[],h:SliceHeader){
  const writes:{key:string;before:string|null;after:string}[]=[]
  for(const role of roles){
    const incoming=planes.filter(p=>p.role===role)
    if(!incoming.length)continue
    const key=storeKey(h,role),before=localStorage.getItem(key),records:Records=checkedStoredMeasurements(key)
    const ids=new Map(records.map(r=>[r.id,r])),sections=new Map(readMeasuredSections(key).map(s=>[s.key,s]))
    for(const p of incoming){
      for(const v of p.vectors){
        const old=ids.get(v.id)
        if(old){
          check(old.scope==='image' && old.patient && old.layer==='image' && old.seriesId===key &&
            old.frameOfReferenceUid===h.geometry.frameOfReferenceUid && old.frameKey===p.key &&
            JSON.stringify(vector(old))===JSON.stringify(vector(v)),'CPR measurement conflicts with a local edit')
          if(p.pose)old.referencePose=p.pose
        }else{
          const row={...v,scope:'image' as const,patient:true,layer:'image',seriesId:key,frameId:'',frameKey:p.key,
            frameOfReferenceUid:h.geometry.frameOfReferenceUid,referencePose:p.pose}
          // Runtime statistics are regenerated on display and are never part of storage.
          records.push(row)
        }
      }
      if(p.section){
        const {viewId:_view,dataVersion:_version,...sample}=historyRequest(p.section,h)
        sections.set(p.key,{key:p.key,distance:p.section.distance,sample:{...sample,sectionColumn:sample.sectionColumn!}})
      }
    }
    const after=JSON.stringify({version:1,records,sections:role==='section'?[...sections.values()]:undefined})
    writes.push({key,before,after})
  }
  let n=0
  try{for(const w of writes){localStorage.setItem(w.key,w.after);n++}}
  catch(e){for(const w of writes.slice(0,n).reverse()){
    if(w.before===null)localStorage.removeItem(w.key);else localStorage.setItem(w.key,w.before)
  }throw e}
  for(const w of writes)reloadMeasurementScope(w.key)
}
