import type { MtfPlane, RampRequest } from '@shared/generated/backendApi'

export type RampCorners = RampRequest['pixelCorners']
export type RampPoint = RampCorners[0]
type Grid = Pick<MtfPlane,'width'|'height'|'spacingXyMm'>
export type RampBox = {centerX:number; centerY:number; widthMm:number; heightMm:number}
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high))

function patientSpacing(grid:Grid) {
  const xy=grid.spacingXyMm
  return xy?.length===2 && xy.every(s=>Number.isFinite(s) && s>0) ? xy : null
}

export function rampBoxFields(grid:Grid, corners?:RampCorners): RampBox | null {
  const xy=patientSpacing(grid)
  if (!xy) return null
  if (corners) {
    const [[a,b],[c,d]]=corners
    return {centerX:(a+c)/2,centerY:(b+d)/2,widthMm:Math.abs(c-a)*xy[0],heightMm:Math.abs(d-b)*xy[1]}
  }
  const side=Math.min(10,grid.width*xy[0]/2,grid.height*xy[1]/2)
  return {centerX:(grid.width-1)/2,centerY:(grid.height-1)/2,widthMm:side,heightMm:side}
}

export function rampBoxCorners(grid:Grid, box:RampBox, direction:RampRequest['direction']): RampCorners | null {
  const xy=patientSpacing(grid)
  if (!xy || !Object.values(box).every(Number.isFinite) || box.widthMm<=0 || box.heightMm<=0) return null
  const dx=box.widthMm/(2*xy[0]), dy=box.heightMm/(2*xy[1])
  // Decimal mm / spacing can put an inclusive integer edge one ULP across
  // a pixel center. Account for cancellation relative to the input operands.
  function edge(center:number, delta:number) {
    const n=center+delta, half=Math.round(n*2)/2
    return Math.abs(n-half)<=4*Number.EPSILON*Math.max(1,Math.abs(center),Math.abs(delta)) ? half : n
  }
  const l=edge(box.centerX,-dx), r=edge(box.centerX,dx), t=edge(box.centerY,-dy), b=edge(box.centerY,dy)
  if (l<-.5 || t<-.5 || r>grid.width-.5 || b>grid.height-.5) return null
  const cols=Math.floor(r)-Math.ceil(l)+1, rows=Math.floor(b)-Math.ceil(t)+1
  return cols >= (direction==='x'?8:1) && rows >= (direction==='y'?8:1) ? [[l,t],[r,b]] : null
}

export function rampVertices([[a,b],[c,d]]: RampCorners): RampPoint[] {
  const l=Math.min(a,c), r=Math.max(a,c), t=Math.min(b,d), bottom=Math.max(b,d)
  return [[l,t],[r,t],[r,bottom],[l,bottom]]
}

// Delta is in source pixels from pointer-down, not from the previous event.
export function editRampRect(original: RampCorners, handle: number | null, [dx,dy]: RampPoint,
                             width: number, height: number): RampCorners {
  const vertices = rampVertices(original)
  if (handle !== null) {
    const [x,y] = vertices[handle]
    return [[clamp(x+dx,-.5,width-.5),clamp(y+dy,-.5,height-.5)], vertices[(handle+2)%4]]
  }
  const [left,top] = vertices[0], [right,bottom] = vertices[2]
  dx=clamp(dx,-.5-left,width-.5-right)
  dy=clamp(dy,-.5-top,height-.5-bottom)
  const [[a,b],[c,d]] = original
  return [[a+dx,b+dy],[c+dx,d+dy]]
}
