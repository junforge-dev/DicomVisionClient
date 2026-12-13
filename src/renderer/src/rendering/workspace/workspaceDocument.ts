import { PSEUDOCOLOR_PRESET_OPTIONS } from '../../constants/pseudocolor'
import { getMeasurementPointRequirement, isMeasurementToolType } from '../../composables/measurements/measurementToolRules'
import type { MeasurementToolType } from '../../types/viewer'
import type { Point3 } from '../slice/protocol'

export interface StackWorkspaceDisplay {
  windowFunction?: 'SIGMOID' | 'LINEAR' | 'LINEAR_EXACT' | 'LUT'
  width: number
  center: number
  zoom: number
  panX: number
  panY: number
  rotation: number
  flipX: boolean
  flipY: boolean
  invert: boolean
  preset: string
  interpolation: 'nearest' | 'linear'
  petUnit: string
}

export interface StackWorkspaceMeasurement {
  /** Hash of the record identity, independent of editable geometry. */
  id: string
  index: number
  /** SHA-256 of the measurementFrameKey, never the raw frame key. */
  plane: string
  tool: MeasurementToolType
  scope: 'image' | 'series'
  patient: boolean
  points: Point3[]
  roiCorners?: Point3[]
  freeformMode?: 'polygon' | 'smooth'
  /** Manually positioned label in the same coordinate space as points. */
  labelAnchor?: Point3
}

export interface StackWorkspaceEntry {
  type: 'Stack'
  source: number
  /** Sampling index; its upper bound is known only when the numeric frame is available. */
  index: number
  display: StackWorkspaceDisplay
  measurements?: StackWorkspaceMeasurement[]
}

type TagWorkspaceEntry = { type: 'TAG'; source: number; index: number }

export interface WorkspaceDocument {
  format: 'DicomVisionWorkspace'
  version: 1 | 2 | 3 | 4
  sources: { fingerprint: string; instanceCount: number }[]
  selected: number | null
  tabs: (TagWorkspaceEntry | StackWorkspaceEntry)[]
  active: number | null
}

const legacyMaxBytes = 128 * 1024
export const MAX_WORKSPACE_DOCUMENT_BYTES = 2 * 1024 * 1024
const maxMeasurements = 1024
const maxTotalPoints = 32768
const maxSequencePoints = 10000
const format = 'DicomVisionWorkspace'
// Wire keys from the server's PET_UNIT_ORDER, not free-form unit labels.
const petUnits = new Set(['source', 'kBqml', 'SUVbw', 'SUVbsa', 'SUL', 'percentIDg'])

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('workspace-invalid')
}

function record(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value))
  check(keys.every(k => Object.prototype.hasOwnProperty.call(value, k)))
  check(Reflect.ownKeys(value).every(k => typeof k === 'string' && (keys.includes(k) || optional.includes(k))))
  return value as Record<string, unknown>
}

function list(value: unknown, min: number, max: number): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max)
  // JSON arrays cannot carry named properties or holes. Apply that rule on export too.
  check(Reflect.ownKeys(value).length === value.length + 1)
  const items: unknown[] = []
  for (let i = 0; i < value.length; i++) {
    check(Object.prototype.hasOwnProperty.call(value, i))
    items.push(value[i])
  }
  return items
}

function integer(value: unknown, min: number, max: number): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}

function finite(value: unknown): number {
  check(typeof value === 'number' && Number.isFinite(value))
  return value
}

function stackDisplay(value: unknown): StackWorkspaceDisplay {
  const { width, center, zoom, panX, panY, rotation, flipX, flipY, invert, preset, interpolation, petUnit, windowFunction } =
    record(value, ['width', 'center', 'zoom', 'panX', 'panY', 'rotation', 'flipX', 'flipY', 'invert', 'preset', 'interpolation', 'petUnit'], ['windowFunction'])
  check(windowFunction === undefined || windowFunction === 'LINEAR' || windowFunction === 'SIGMOID' || windowFunction === 'LINEAR_EXACT' || windowFunction === 'LUT')
  check(typeof width === 'number' && Number.isFinite(width) && width > 0)
  check(typeof zoom === 'number' && zoom >= 0.01 && zoom <= 1000)
  check(typeof flipX === 'boolean' && typeof flipY === 'boolean' && typeof invert === 'boolean')
  check(typeof preset === 'string' && PSEUDOCOLOR_PRESET_OPTIONS.some(option => option.key === preset))
  check(interpolation === 'nearest' || interpolation === 'linear')
  check(typeof petUnit === 'string' && petUnits.has(petUnit))
  return { width, center: finite(center), zoom, panX: finite(panX), panY: finite(panY), rotation: finite(rotation),
    flipX, flipY, invert, preset, interpolation, petUnit, ...(windowFunction === undefined ? {} : { windowFunction }) }
}

function digest(value: unknown): string {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

type MeasurementBudget = { records: number; points: number }

function point3(value: unknown, budget: MeasurementBudget): Point3 {
  check(budget.points > 0)
  const [x, y, z] = list(value, 3, 3)
  budget.points--
  return [finite(x), finite(y), finite(z)]
}

function pointList(value: unknown, min: number, max: number, budget: MeasurementBudget): Point3[] {
  return list(value, min, Math.min(max, budget.points)).map(point => point3(point, budget))
}

function stackMeasurements(value: unknown, budget: MeasurementBudget, allowAnchor: boolean): StackWorkspaceMeasurement[] {
  const items = list(value, 1, budget.records)
  budget.records -= items.length
  const ids = new Set<string>()
  const optional = allowAnchor ? ['roiCorners', 'freeformMode', 'labelAnchor'] : ['roiCorners', 'freeformMode']
  return items.map(item => {
    const m = record(item, ['id', 'index', 'plane', 'tool', 'scope', 'patient', 'points'], optional)
    const id = digest(m.id)
    check(!ids.has(id))
    ids.add(id)
    const { tool, scope, patient } = m
    check(typeof tool === 'string' && isMeasurementToolType(tool))
    check((scope === 'image' || scope === 'series') && typeof patient === 'boolean')
    const { minPoints, acceptsMorePoints } = getMeasurementPointRequirement(tool)
    const result: StackWorkspaceMeasurement = {
      id, index: integer(m.index, 0, Number.MAX_SAFE_INTEGER), plane: digest(m.plane), tool, scope, patient,
      points: pointList(m.points, minPoints, acceptsMorePoints ? maxSequencePoints : minPoints, budget)
    }
    if (Object.prototype.hasOwnProperty.call(m, 'roiCorners')) {
      check(tool === 'rect' || tool === 'ellipse')
      result.roiCorners = pointList(m.roiCorners, 4, 4, budget)
    }
    if (Object.prototype.hasOwnProperty.call(m, 'freeformMode')) {
      check(tool === 'freeform' && (m.freeformMode === 'polygon' || m.freeformMode === 'smooth'))
      result.freeformMode = m.freeformMode
    }
    if (Object.hasOwn(m, 'labelAnchor')) result.labelAnchor = point3(m.labelAnchor, budget)
    return result
  })
}

export function isMeasuredWorkspaceVersion(version: unknown): version is 3 | 4 {
  return version === 3 || version === 4
}

function validate(value: unknown, saving = false): WorkspaceDocument {
  const doc = record(value, ['format', 'version', 'sources', 'selected', 'tabs', 'active'])
  const version = doc.version
  check(doc.format === format && (version === 1 || version === 2 || isMeasuredWorkspaceVersion(version)))
  const fingerprints = new Set<string>()
  const sources = list(doc.sources, 1, 128).map(item => {
    const source = record(item, ['fingerprint', 'instanceCount'])
    const fingerprint = digest(source.fingerprint)
    check(!fingerprints.has(fingerprint))
    fingerprints.add(fingerprint)
    return { fingerprint, instanceCount: integer(source.instanceCount, 1, Number.MAX_SAFE_INTEGER) }
  })
  const selected = doc.selected === null ? null : integer(doc.selected, 0, sources.length - 1)
  const tabSources = { TAG: new Set<number>(), Stack: new Set<number>() }
  const budget = { records: maxMeasurements, points: maxTotalPoints }
  const tabs = list(doc.tabs, 0, 64).map((item): TagWorkspaceEntry | StackWorkspaceEntry => {
    check(item !== null && typeof item === 'object' && 'type' in item)
    const type = item.type
    check(type === 'TAG' || (version !== 1 && type === 'Stack'))
    const tab = record(item, type === 'TAG' ? ['type', 'source', 'index'] : ['type', 'source', 'index', 'display'],
      type === 'Stack' && isMeasuredWorkspaceVersion(version) ? ['measurements'] : [])
    const source = integer(tab.source, 0, sources.length - 1)
    check(!tabSources[type].has(source))
    tabSources[type].add(source)
    if (type === 'TAG') return { type, source, index: integer(tab.index, 0, sources[source].instanceCount - 1) }
    const entry: StackWorkspaceEntry = { type, source, index: integer(tab.index, 0, Number.MAX_SAFE_INTEGER), display: stackDisplay(tab.display) }
    if (Object.hasOwn(tab, 'measurements')) entry.measurements = stackMeasurements(tab.measurements, budget, version === 4)
    return entry
  })
  check((doc.active === null) === (tabs.length === 0))
  const active = doc.active === null ? null : integer(doc.active, 0, tabs.length - 1)
  const hasAnchor = tabs.some(tab => tab.type === 'Stack' && tab.measurements?.some(m => Object.hasOwn(m, 'labelAnchor')))
  const compatibleVersion = hasAnchor ? 4 : budget.records < maxMeasurements ? 3 : tabSources.Stack.size ? 2 : 1
  check(saving || !isMeasuredWorkspaceVersion(version) || version === compatibleVersion)
  return { format, version: saving ? compatibleVersion : version, sources, selected, tabs, active }
}

function checkedSize(text: string, maxBytes: number): number {
  if (text.length > maxBytes) throw new Error('workspace-too-large')
  const size = new TextEncoder().encode(text).length
  if (size > maxBytes) throw new Error('workspace-too-large')
  return size
}

export function decodeWorkspaceDocument(text: string): WorkspaceDocument {
  check(typeof text === 'string')
  const size = checkedSize(text, MAX_WORKSPACE_DOCUMENT_BYTES)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch {
    throw new Error(size > legacyMaxBytes ? 'workspace-too-large' : 'workspace-invalid')
  }
  if (size > legacyMaxBytes && !(parsed && typeof parsed === 'object' && 'version' in parsed && isMeasuredWorkspaceVersion(parsed.version)))
    throw new Error('workspace-too-large')
  return validate(parsed)
}

export function encodeWorkspaceDocument(doc: WorkspaceDocument): string {
  const validated = validate(doc, true)
  const text = JSON.stringify(validated)
  checkedSize(text, isMeasuredWorkspaceVersion(validated.version) ? MAX_WORKSPACE_DOCUMENT_BYTES : legacyMaxBytes)
  return text
}

export function bindWorkspaceSources(
  doc: WorkspaceDocument,
  available: { seriesId: string; fingerprint: string; instanceCount: number }[]
): string[] {
  return validate(doc).sources.map(({ fingerprint, instanceCount }) => {
    let match: string | undefined
    for (const candidate of available) {
      if (candidate.fingerprint !== fingerprint || candidate.instanceCount !== instanceCount) continue
      if (match !== undefined) throw new Error('workspace-source-ambiguous')
      match = candidate.seriesId
    }
    if (match === undefined) throw new Error('workspace-source-missing')
    return match
  })
}
