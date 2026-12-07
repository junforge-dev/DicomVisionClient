import { invertDisplay, project2, type Affine2, type Point2 } from '../../rendering/slice/geometry'

export interface AirDragBasis {
  center: Point2
  radii: Point2
  diameter: number
  size: Point2
  // Maps the unit disk onto the displayed ellipse, including flips and rotation.
  matrix: Affine2
}
export interface AirCircle { center: Point2; diameter: number }
export const airHandles = [[1,0],[0,1],[-1,0],[0,-1]] as const

export function airDragGeometry(basis: AirDragBasis, delta: Point2, handle: number | null): AirCircle | null {
  const {center:[x,y], radii:[rx,ry], diameter, size:[w,h], matrix:[a,b,c,d]} = basis
  if (Math.abs(a*d-b*c)<1e-14 || ![a,b,c,d,...delta,x,y,rx,ry,w,h,diameter].every(Number.isFinite) ||
      Math.min(rx,ry,diameter,w,h)<=0) return null
  const [u,v] = project2(invertDisplay([a,b,c,d,0,0]),delta)
  if (handle === null) return {center:[
    Math.max(rx,Math.min(w-1-rx,x+rx*u)), Math.max(ry,Math.min(h-1-ry,y+ry*v))
  ], diameter}
  const [ux,uy] = airHandles[handle]
  const maxDiameter = diameter*Math.min(x/rx,(w-1-x)/rx,y/ry,(h-1-y)/ry)
  return {center:[x,y], diameter: Math.max(2,Math.min(maxDiameter,diameter*(1+u*ux+v*uy)))}
}
