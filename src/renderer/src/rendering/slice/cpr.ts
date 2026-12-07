import { api } from '../../services/api'
import type { CprInterval } from './cprInterval'
import { rememberSection } from './cprSectionHistory'
import { LatestSliceQueue, SliceCache } from './cache'
import { decodeHttpSlice, type Point3, type SliceFrame } from './protocol'
import type {SliceViewport} from './runtime'
import type {MprViewportKey} from '../../types/viewer'

export function confirmedCprPlanes(sources:Partial<Record<MprViewportKey,string>>|undefined,
  lookup:(id:string)=>SliceViewport|undefined) {
  const planes=(['mpr-ax','mpr-cor','mpr-sag'] as const).flatMap(key=>{
    const source=sources?.[key], view=source?.startsWith('slice:') && lookup(source.split(':')[1])
    return view && view.source===source && view.frame.header.geometry.pixelToPatient && view.frame.header.geometry.patientToPixel
      ? [{key,frame:view.frame,display:view.display}] : []
  })
  return planes.length===3 && planes.every(p=>p.frame.header.dataVersion===planes[0].frame.header.dataVersion) ? planes : []
}

export interface CprQuery {
  viewId: string
  dataVersion: string
  pathId: string
  pathRevision: number
  points: readonly Point3[]
  sectionColumn?: number
  stepMm?: number
  widthMm?: number
  angleRadians?: number
  thicknessMm?: number
  projection?: 'thin' | 'mean' | 'mip'
}

export interface CprDraft {
  intervalMm?: CprInterval
  query: CprQuery
  plane: string
  column: number
  referenceCenters?: Partial<Record<'mpr-ax'|'mpr-cor'|'mpr-sag', Point3>>
}

export type CprGeometry = { pathId: string; pathRevision: number } & (
  { sectionColumn: null; centers: Point3[]; laterals: Point3[]; distancesMm: number[]; offsetsMm: number[] } |
  { sectionColumn: number; distanceMm: number }
)

async function fetchCpr(query: CprQuery, requestId: string, generation: number): Promise<SliceFrame> {
  const response = await api.post<ArrayBuffer>('/view/cpr', { ...query, requestId, generation }, { responseType: 'arraybuffer' })
  return decodeHttpSlice(response.data)
}

const point = (v: Point3) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
let nextChannel = 0

/** One channel per output pane; dispose on path removal or source/view change. */
export async function checkedCpr(query: CprQuery, generation: number, fetch = fetchCpr): Promise<SliceFrame> {
    const requestId = `cpr:${++nextChannel}:${generation}`
    const frame = await fetch(query, requestId, generation)
    const { metadata: { cpr }, geometry, ...header } = frame.header
    if (header.requestId !== requestId || header.generation !== generation || header.viewId !== query.viewId ||
        header.dataVersion !== query.dataVersion || !cpr || cpr.pathId !== query.pathId ||
        cpr.pathRevision !== query.pathRevision || cpr.sectionColumn !== (query.sectionColumn ?? null)) {
      throw new Error('CPR source or path changed')
    }
    if (cpr.sectionColumn === null) {
      if (geometry.pixelToPatient !== null || geometry.spacing !== null ||
          ![cpr.centers, cpr.laterals].every(a => Array.isArray(a) && a.length === geometry.width && a.every(point)) ||
          !Array.isArray(cpr.distancesMm) || cpr.distancesMm.length !== geometry.width || !cpr.distancesMm.every(Number.isFinite) ||
          !Array.isArray(cpr.offsetsMm) || cpr.offsetsMm.length !== geometry.height || !cpr.offsetsMm.every(Number.isFinite)) {
        throw new Error('Invalid curved patient geometry')
      }
    } else if (!geometry.pixelToPatient || !Number.isFinite(cpr.distanceMm)) {
      throw new Error('Invalid CPR cross-section')
    }
    rememberSection(query,frame.header)
    return frame
}

export function createCprChannel(present: (frame: SliceFrame) => void, failure: (error: unknown) => void, fetch = fetchCpr) {
  const queue = new LatestSliceQueue<CprQuery>(new SliceCache(0), (q,g) => checkedCpr(q,g,fetch), present, failure)
  return {
    request(query: CprQuery) {
      queue.request('', { ...query, points: query.points.map(([x,y,z]) => [x,y,z] as const) })
    },
    dispose() { queue.dispose() }
  }
}
