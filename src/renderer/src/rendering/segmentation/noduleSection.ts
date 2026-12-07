import type { Point2 } from '../slice/geometry'

// Intersect the 12 edges before projection. The projection of the enclosing
// LPS axis-aligned bounds is not the section of an oblique detection.
export function noduleSection(corners: number[][], m?: number[][]): Point2[] {
  if (!m || m.length !== 4 || !m.every(r => r.length === 4 && r.every(Number.isFinite)) ||
      corners.length !== 8 || !corners.every(p => p.length === 3 && p.every(Number.isFinite))) return []
  const col = (i:number) => [m[0][i],m[1][i],m[2][i]]
  const dot = (a:number[],b:number[]) => a.reduce((v,n,i) => v+n*b[i],0)
  const x=col(0),y=col(1),o=col(3)
  const normal=[x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]]
  const det=dot(normal,normal)
  if (det < 1e-20) return []
  const xx=dot(x,x), yy=dot(y,y), xy=dot(x,y)
  const coords = corners.map(p => {
    const d=p.map((n,i)=>n-o[i]), dx=dot(d,x), dy=dot(d,y)
    return [(yy*dx-xy*dy)/det,(xx*dy-xy*dx)/det,dot(d,normal)/Math.sqrt(det)]
  })
  const points:Point2[]=[]
  const add = (x:number,y:number) => {
    if (!points.some(p => Math.hypot(x-p[0],y-p[1])<1e-6)) points.push([x,y])
  }
  coords.forEach(([x,y,z],i) => {
    if (Math.abs(z)<=1e-6) add(x,y)
    for (const bit of [1,2,4]) {
      if (i & bit) continue
      const [a,b,c]=coords[i|bit]
      if ((z < -1e-6 && c > 1e-6) || (c < -1e-6 && z > 1e-6)) {
        const t=z/(z-c); add(x+t*(a-x),y+t*(b-y))
      }
    }
  })
  if (points.length<3) return []
  const cx=points.reduce((v,p)=>v+p[0],0)/points.length, cy=points.reduce((v,p)=>v+p[1],0)/points.length
  return points.sort((a,b)=>Math.atan2(a[1]-cy,a[0]-cx)-Math.atan2(b[1]-cy,b[0]-cx))
}
