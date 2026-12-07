import { project3, type Point2 } from './geometry'
import type {Point3,SliceGeometry} from './protocol'

export interface SamplingStation {center:Point3; lateral:Point3; width:number; slab:number}

export function guideLabelAnchor(a:Point2,b:Point2,width:number,height:number):Point2|null {
  const center:Point2=[(a[0]+b[0])/2,(a[1]+b[1])/2]
  if(center[0]>=0 && center[0]<=width && center[1]>=0 && center[1]<=height) return center
  let lo=0,hi=1
  for(const [from,to,limit] of [[a[0],b[0],width],[a[1],b[1],height]]) {
    const d=to-from
    if(Math.abs(d)<1e-8) {
      if(from<0 || from>limit) return null
    } else {
      const t0=-from/d,t1=(limit-from)/d
      lo=Math.max(lo,Math.min(t0,t1)); hi=Math.min(hi,Math.max(t0,t1))
      if(lo>hi) return null
    }
  }
  const t=(lo+hi)/2
  return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]
}

export function referenceGuide(plane:SliceGeometry, spacingMm:number, patient:Point3, lateral:Point3, width:number) {
  const inverse=plane.patientToPixel
  if(!inverse || !plane.spacing || !(spacingMm>0 && width>0)) return null
  const at=(distance:number)=>project3(inverse,[
    patient[0]+distance*lateral[0],patient[1]+distance*lateral[1],patient[2]+distance*lateral[2]])
  const a=at(-width/2), b=at(width/2), center=at(0)
  // Unlike the image axes, patientToPixel's third component already measures mm.
  const onPlane=Math.abs(center[2])<=spacingMm*(.5+1e-8)
  const endOn=Math.hypot((b[0]-a[0])*plane.spacing[0],(b[1]-a[1])*plane.spacing[1])<=1e-6
  const projected=!onPlane || !endOn && Math.abs(b[2]-a[2])>1e-6
  const xy=(p:Point3):Point2=>[p[0],p[1]]
  return {a:xy(a),b:xy(b),center:xy(center),onPlane,kind:projected?'projection':endOn?'point':'line'} as const
}

export function sectionGuide(plane:SliceGeometry,width:number,slab:number) {
  if(!plane.spacing) return null
  const x=(plane.width-1)/2, center=(plane.height-1)/2
  const w=width/(2*plane.spacing[0]), h=slab/(2*plane.spacing[1])
  return {left:x-Math.min(x,w),right:x+Math.min(x,w),center,
    bounds:h>0 && h<=center ? [center-h,center+h] : [],clipped:w>x+1e-6}
}
