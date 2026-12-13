import { freeformBoundary, openCurvePixelPath } from '../../composables/measurements/measurementGeometry'
import { hasRequiredMeasurementPoints, isMeasurementToolType } from '../../composables/measurements/measurementToolRules'
import type { StackWorkspaceMeasurement } from '../workspace/workspaceDocument'
import { project3, type Point2 } from './geometry'
import { reloadMeasurementScope, stackMeasurementSnapshot, stackMeasurementSource, type StoredMeasurement } from './measurements'
import { measurementFrameKey, measurementSeriesKey } from './measurementStorage'
import { isReachableLabelPixel } from './measurementLabelAnchor'
import type { Point3, SliceGeometry, SliceHeader } from './protocol'

type Vector = Pick<StackWorkspaceMeasurement, 'tool' | 'scope' | 'patient' | 'points' | 'roiCorners' | 'freeformMode' | 'labelAnchor'>
type Failure = 'plane' | 'budget' | 'storage' | 'conflict'
function check(ok: unknown, reason: Failure = 'plane'): asserts ok {
  if (!ok) throw new Error('workspace-measurement-' + reason)
}
const digestPattern = /^[0-9a-f]{64}$/
async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
}
function portableId(id: string) {
  return id.startsWith('ws3-') && digestPattern.test(id.slice(4)) ? id.slice(4) :
    digest('DicomVision:stack-measurement-id:v3\0' + id)
}
function vectors(v: Vector): Vector {
  return {tool:v.tool, scope:v.scope, patient:v.patient, points:v.points,
    ...(v.labelAnchor ? {labelAnchor:v.labelAnchor} : {}),
    ...(v.roiCorners ? {roiCorners:v.roiCorners} : {}), ...(v.freeformMode ? {freeformMode:v.freeformMode} : {})}
}
function equivalent(a: Vector, b: Vector) {
  const normalized = (v: Vector) => JSON.stringify({...vectors(v),
    freeformMode:v.tool === 'freeform' ? v.freeformMode ?? 'polygon' : undefined})
  return normalized(a) === normalized(b)
}

type Anchor = {key: string; sop: string; geometry: SliceGeometry; channels: number; plane: string; source?: StoredMeasurement['source']}
function validGeometry(g: SliceGeometry) {
  check(g && Number.isSafeInteger(g.width) && g.width > 0 && Number.isSafeInteger(g.height) && g.height > 0 &&
    (g.spacing === null || Array.isArray(g.spacing) && g.spacing.length === 2 && g.spacing.every(n => Number.isFinite(n) && n > 0)))
  const a = g.pixelToPatient, b = g.patientToPixel
  if (a === null && b === null) return
  check(a && b && [a,b].every(m => Array.isArray(m) && m.length === 4 && m.every(row =>
    Array.isArray(row) && row.length === 4 && row.every(Number.isFinite)) &&
    m[3].every((n: number,i: number) => n === Number(i === 3))))
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const product = a[i].reduce((sum, n, k) => sum + n * b[k][j], 0)
    check(Math.abs(product - Number(i === j)) < 1e-4)
  }
}

// Legacy Stack frame keys contain the historical geometry and SOP but no slice index.
// A SOP that names multiple sampled planes cannot be resolved by the SOP-only lookup.
class Anchors {
  byKey = new Map<string, Anchor>()
  bySop = new Map<string, Anchor>()
  byIndex = new Map<number, Anchor>()
  total: number
  constructor(readonly header: SliceHeader) {
    const info = header.metadata.slice_info
    check(info && Number.isSafeInteger(info.total) && info.total > 0 &&
      ['Stack','PET'].includes(header.metadata.viewType ?? 'Stack') && !header.metadata.fusionInfo)
    this.total = info.total
  }
  async parse(key: string): Promise<Anchor> {
    const cached = this.byKey.get(key)
    if (cached) return cached
    check(this.byKey.size < 32, 'budget') // Includes the displayed frame, as in workspace staging.
    check(typeof key === 'string' && key.length < 16384)
    let fields
    try { fields = JSON.parse(key) } catch { throw new Error('workspace-measurement-plane') }
    check(Array.isArray(fields) && fields.length === 5)
    const [sop, frame, geometry, mip, layers] = fields
    check(typeof sop === 'string' && sop.length > 0 && (frame === null || Number.isSafeInteger(frame) && frame > 0) &&
      mip === null && Array.isArray(layers) && layers.length === 1 && Array.isArray(layers[0]) &&
      layers[0].length === 2 && layers[0][0] === 'image' && [1,3].includes(layers[0][1]))
    validGeometry(geometry)
    check(geometry.frameOfReferenceUid === this.header.geometry.frameOfReferenceUid)
    check(!this.bySop.has(sop))
    const anchor = {key, sop, geometry, channels:layers[0][1], plane:await digest(key)}
    this.byKey.set(key, anchor); this.bySop.set(sop, anchor)
    return anchor
  }
  bind(index: number, anchor: Anchor) {
    check(Number.isSafeInteger(index) && index >= 0 && index < this.total &&
      (!this.byIndex.has(index) || this.byIndex.get(index) === anchor))
    this.byIndex.set(index, anchor)
  }
  async actual(h: SliceHeader, index: number) {
    check(h && h.metadata.slice_info?.current === index && h.metadata.slice_info.total === this.total &&
      measurementSeriesKey(h) === measurementSeriesKey(this.header) && h.dataVersion === this.header.dataVersion &&
      h.metadata.seriesId === this.header.metadata.seriesId)
    const anchor = await this.parse(measurementFrameKey(h))
    anchor.source = stackMeasurementSource(h)
    this.bind(index, anchor)
    return anchor
  }
}

const maxRecords = 1024, maxPoints = 32768, maxRoiWork = 32 * 1024 * 1024
function budget() { return {records:0, points:0, imageWork:new Map<Anchor, number>(), seriesRois:0, seriesEdges:0} }
function checkVisibleBudget(anchors: Anchors, cost: ReturnType<typeof budget>) {
  // Series vectors are visible on each plane; image vectors on different planes are never sampled together.
  for (const a of anchors.byKey.values()) {
    const {width,height} = a.geometry
    const work = (cost.imageWork.get(a) ?? 0) + cost.seriesRois*width*height*a.channels + cost.seriesEdges*height
    check(work <= maxRoiWork, 'budget')
  }
}
function validate(v: Vector, a: Anchor, cost: ReturnType<typeof budget>) {
  const g = a.geometry
  check(isMeasurementToolType(v.tool) && (v.scope === 'series' || v.scope === 'image') &&
    v.patient === !!g.patientToPixel && Array.isArray(v.points) && hasRequiredMeasurementPoints(v.tool, v.points.length))
  const rect = v.tool === 'rect' || v.tool === 'ellipse'
  check(v.roiCorners === undefined || rect && Array.isArray(v.roiCorners) && v.roiCorners.length === 4)
  check(v.freeformMode === undefined || v.tool === 'freeform' && ['smooth','polygon'].includes(v.freeformMode))
  check(++cost.records <= maxRecords && v.points.length <= 10000 &&
    (cost.points += v.points.length + (v.roiCorners?.length ?? 0) + Number(v.labelAnchor !== undefined)) <= maxPoints, 'budget')
  if (v.labelAnchor !== undefined) {
    const p = v.labelAnchor
    check(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) &&
      isReachableLabelPixel(g.patientToPixel ? project3(g.patientToPixel, p) : p))
  }
  const pixel = (p: Point3): Point2 => {
    check(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
    const [x,y,z] = g.patientToPixel ? project3(g.patientToPixel,p) : p
    check(Math.abs(z) <= 1e-4 && x >= -.50001 && x <= g.width-.49999 && y >= -.50001 && y <= g.height-.49999)
    return [x,y]
  }
  const points = v.points.map(pixel), [p,q] = points
  const distance = (p: Point2, q: Point2) => Math.hypot(p[0]-q[0], p[1]-q[1])
  const series = v.scope === 'series'
  if (rect || v.tool === 'freeform') {
    // The statistics worker receives the full layer, even for a one-pixel ROI.
    const samples = g.width*g.height*a.channels
    if (series) cost.seriesRois++
    else cost.imageWork.set(a, (cost.imageWork.get(a) ?? 0) + samples)
  }
  if (rect && v.roiCorners) {
    const [o,b,c,d] = v.roiCorners.map(pixel)
    const ux=b[0]-o[0], uy=b[1]-o[1], vx=d[0]-o[0], vy=d[1]-o[1]
    const [sx,sy] = g.spacing ?? [1,1]
    check(distance(o,p)<1e-5 && distance(c,q)<1e-5 && distance(c,[b[0]+vx,b[1]+vy])<1e-5 &&
      Math.abs(ux*vy-uy*vx)>1e-8 &&
      Math.abs(ux*vx*sx*sx+uy*vy*sy*sy) <= 1e-5*Math.hypot(ux*sx,uy*sy)*Math.hypot(vx*sx,vy*sy))
  } else if (rect) {
    check(Math.abs((p[0]-q[0])*(p[1]-q[1])) > 1e-8)
  } else if (v.tool === 'freeform') {
    const path = freeformBoundary(points, v.freeformMode)
    check(path)
    if (series) cost.seriesEdges += path.length
    else cost.imageWork.set(a, cost.imageWork.get(a)! + path.length*g.height)
  } else if (v.tool === 'curve') {
    check(openCurvePixelPath(points).length >= 2)
  } else {
    check(distance(p,q)>1e-8 && (v.tool !== 'angle' || distance(q,points[2])>1e-8))
  }
}

type Snapshot = ReturnType<typeof stackMeasurementSnapshot>
function unchanged(header: SliceHeader, original: Snapshot) {
  const next = stackMeasurementSnapshot(header)
  check(next.key === original.key && next.raw === original.raw, 'storage')
}
async function localVectors(store: Snapshot, anchors: Anchors, cost: ReturnType<typeof budget>) {
  const local = new Map<string, {row: StoredMeasurement; anchor: Anchor}>()
  check(store.rows.length <= maxRecords, 'budget')
  for (const row of store.rows) {
    check(row.frameKey && row.id && typeof row.frameId === 'string' && row.seriesId === store.key && row.layer === 'image' &&
      !row.referencePose && row.frameOfReferenceUid === anchors.header.geometry.frameOfReferenceUid, 'storage')
    const anchor = await anchors.parse(row.frameKey)
    validate(row, anchor, cost)
    const id = await portableId(row.id)
    check(!local.has(id), 'conflict')
    local.set(id, {row,anchor})
  }
  return local
}

export async function captureStackMeasurements(header: SliceHeader, resolve: (sops: string[]) => Promise<number[]>): Promise<StackWorkspaceMeasurement[]> {
  const store = stackMeasurementSnapshot(header)
  if (!store.rows.length) return []
  const anchors = new Anchors(header), current = header.metadata.slice_info!.current
  const here = await anchors.actual(header,current)
  const cost = budget(), local = await localVectors(store, anchors, cost)
  checkVisibleBudget(anchors,cost)
  const remote = [...anchors.bySop.values()].filter(a => a !== here)
  const indices = new Map([[here,current]])
  if (remote.length) {
    const found = await resolve(remote.map(a => a.sop))
    check(Array.isArray(found) && found.length === remote.length)
    remote.forEach((a,i) => { anchors.bind(found[i],a); indices.set(a,found[i]) })
  }
  unchanged(header,store)
  return Array.from(local, ([id,{row,anchor}]) => ({id,index:indices.get(anchor)!,plane:anchor.plane,...vectors(row)}))
}

// Snapshot only protocol fields before yielding to caller-controlled frame lookups.
function detached(input: StackWorkspaceMeasurement[]) {
  check(Array.isArray(input) && input.length <= maxRecords,'budget')
  let count = 0
  const copy = (points: Point3[]) => {
    check(Array.isArray(points))
    check(points.length <= 10000 && (count += points.length) <= maxPoints,'budget')
    return Array.from(points, (p): Point3 => {
      check(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
      return [p[0],p[1],p[2]]
    })
  }
  return Array.from(input,v => {
    check(v && typeof v.id === 'string' && digestPattern.test(v.id) && typeof v.plane === 'string' && digestPattern.test(v.plane))
    return {id:v.id,plane:v.plane,index:v.index,tool:v.tool,scope:v.scope,patient:v.patient,points:copy(v.points),
      labelAnchor:v.labelAnchor === undefined ? undefined : copy([v.labelAnchor])[0],
      roiCorners:v.roiCorners === undefined ? undefined : copy(v.roiCorners),freeformMode:v.freeformMode}
  })
}

export async function prepareStackMeasurementMerge(header: SliceHeader, records: StackWorkspaceMeasurement[],
  frameFor: (index: number) => Promise<SliceHeader>): Promise<{commit: () => void; rollback: () => void}> {
  const store = stackMeasurementSnapshot(header), {key,raw} = store
  let after = raw
  if (records.length || store.rows.length) {
    check(key,'storage')
    const incoming = detached(records)
    const anchors = new Anchors(header), current = header.metadata.slice_info!.current
    await anchors.actual(header,current)
    const cost = budget(), local = await localVectors(store, anchors, cost)
    const ids = new Set<string>(), additions: StoredMeasurement[] = []
    for (const v of incoming) {
      check(Number.isSafeInteger(v.index) && v.index >= 0 && v.index < anchors.total)
      check(!ids.has(v.id),'conflict'); ids.add(v.id)
      let a = anchors.byIndex.get(v.index)
      if (!a) {
        const h = await frameFor(v.index)
        a = await anchors.actual(h,v.index)
        // Distinct indices must not alias the same SOP, even for equal geometry.
        check(new Set(anchors.byIndex.values()).size === anchors.byIndex.size)
      }
      check(a.plane === v.plane)
      const old = local.get(v.id)
      if (old) {
        check(old.anchor === a && equivalent(old.row,v),'conflict')
      } else {
        validate(v,a,cost)
        additions.push({id:'ws3-'+v.id,frameId:'',frameKey:a.key,source:a.source,layer:'image',seriesId:key,
          frameOfReferenceUid:a.geometry.frameOfReferenceUid,...vectors(v)})
      }
    }
    checkVisibleBudget(anchors,cost)
    if (additions.length) after = JSON.stringify({version:1,records:[...store.rows,...additions]})
    unchanged(header,store)
  }
  let written = false
  return {
    commit() {
      unchanged(header,store)
      if (after === raw) return
      try { localStorage.setItem(key!,after!) } catch { throw new Error('workspace-measurement-storage') }
      written = true
      reloadMeasurementScope(key!)
    },
    rollback() {
      if (!written) return
      try {
        // Undo only this write; another scope may now exist and must be left alone.
        check(localStorage.getItem(key!) === after,'storage')
        if (raw === null) localStorage.removeItem(key!)
        else localStorage.setItem(key!,raw)
      } catch { throw new Error('workspace-measurement-storage') }
      written = false
      reloadMeasurementScope(key!)
    }
  }
}
