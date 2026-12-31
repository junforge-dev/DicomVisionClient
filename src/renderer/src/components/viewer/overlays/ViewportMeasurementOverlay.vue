<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import AppIcon from '../../AppIcon.vue'
import MeasurementLabelBox from './MeasurementLabelBox.vue'
import type { LinkedShapeDraft } from '../../../composables/measurements/linkedStackGeometryEdit'
import type {
  DraftMeasurementMode,
  MeasurementDraft,
  MeasurementDraftPoint,
  MeasurementOverlay,
  MeasurementToolType,
  ViewTransformInfo
} from '../../../types/viewer'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { allowPerimeterLabel } from '../../../composables/measurements/measurementLabelPreferences'
import { editedFreeformOutline, getSmoothCurveSegments, isValidMeasurement, MEASUREMENT_HIT_RADIUS_PX } from '../../../composables/measurements/measurementGeometry'
import {
  getFinalizedPointSequencePoints,
  isPointSequenceMeasurement,
  isTwoPointLineMeasurement
} from '../../../composables/measurements/measurementToolRules'
import {
  getOverlayHandlePointsFromRectBounds,
  getOverlayRectBoundsFromScreenPoints,
  toOverlayScreenPoint,
  type OverlayRectBounds,
  type OverlayScreenPoint
} from './overlayGeometry'
import { buildAlignmentGuideGeometry, type AlignmentGuideGeometry } from './alignmentGuideGeometry'

interface RenderedMeasurement {
  key: string
  measurementId: string | null
  toolType: MeasurementToolType
  points: MeasurementDraftPoint[]
  screenPoints: OverlayScreenPoint[]
  handlePoints: OverlayScreenPoint[]
  labelLines: string[]
  labelMoveToken?: string
  labelStyle: { left: string; top: string; translate: string; maxWidth: string } | null
  rectBounds: OverlayRectBounds | null
  automaticRoi: OverlayRectBounds | null
  roiTransform?: string
  smoothPathD: string
  presentationVertices?: string
  closesSmoothPath: boolean
  alignmentGuide: AlignmentGuideGeometry | null
  mode: 'committed' | 'selected' | 'moving' | 'draft'
}

interface ParsedLabelLine {
  key: string | null
  value: string
  heading?: string
  suffix?: string
}

const committedStrokeOuter = 'rgba(3,15,24,0.92)'
const draftStrokeOuter = 'rgba(56,22,4,0.92)'
const POINT_CLOSE_EPSILON = 0.0005

const { measurementStylePreference, roiStatOptions } = useUiPreferences()
const showPerimeter = computed(() => roiStatOptions.value.some(option => option.key === 'perimeter' && option.enabled))
const { overlayCopy } = useUiLocale()

const props = withDefaults(
  defineProps<{
    labelViewId?: string
    labelGuides?: readonly OverlayRectBounds[]
    mobileMpr?: boolean
    draftMeasurementMode?: DraftMeasurementMode | null
    draftMeasurement?: MeasurementDraft | null
    focusState?: 'focus' | 'context' | 'neutral'
    hideDraftHandles?: boolean
    measurements?: MeasurementOverlay[]
    viewportSize?: { width: number; height: number }
    imageFrame: {
      left: number
      top: number
      width: number
      height: number
    }
    viewportTransform?: ViewTransformInfo | null
  }>(),
  {
    draftMeasurementMode: null,
    draftMeasurement: null,
    focusState: 'neutral',
    hideDraftHandles: false,
    measurements: () => [],
    viewportTransform: null
  }
)

const emit = defineEmits<{
  copySelectedMeasurement: []
  deleteSelectedMeasurement: [measurementId?: string]
}>()

function getHandlePoints(
  toolType: MeasurementToolType,
  screenPoints: OverlayScreenPoint[],
  rectBounds: { left: number; top: number; width: number; height: number } | null
): OverlayScreenPoint[] {
  if ((toolType === 'rect' || toolType === 'ellipse') && rectBounds) {
    return getOverlayHandlePointsFromRectBounds(rectBounds)
  }
  return screenPoints
}

function getLabelPosition(
  toolType: MeasurementToolType,
  screenPoints: OverlayScreenPoint[],
  rectBounds: { left: number; top: number; width: number; height: number } | null
) {
  if (!screenPoints.length) {
    return null
  }

  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
  const minX = props.imageFrame.left + 8
  const maxX = Math.max(props.imageFrame.left + props.imageFrame.width - 16, minX)
  const minY = props.imageFrame.top + 8
  const maxY = Math.max(props.imageFrame.top + props.imageFrame.height - 16, minY)

  if ((isTwoPointLineMeasurement(toolType) || toolType === 'curve') && screenPoints.length >= 2) {
    const anchor = screenPoints[screenPoints.length - 1]
    return {
      x: clamp(anchor.x + 12, minX, maxX),
      y: clamp(anchor.y - 28, minY, maxY)
    }
  }

  if ((toolType === 'rect' || toolType === 'ellipse' || toolType === 'freeform') && rectBounds) {
    return {
      x: clamp(rectBounds.left + rectBounds.width + 12, minX, maxX),
      y: clamp(rectBounds.top - 24, minY, maxY)
    }
  }

  if (toolType === 'angle') {
    const anchor = screenPoints.length >= 2 ? screenPoints[1] : screenPoints[0]
    return {
      x: clamp(anchor.x + 12, minX, maxX),
      y: clamp(anchor.y - 28, minY, maxY)
    }
  }

  return {
    x: clamp(screenPoints[0].x + 12, minX, maxX),
    y: clamp(screenPoints[0].y - 28, minY, maxY)
  }
}

function getScreenBounds(screenPoints: OverlayScreenPoint[]): { left: number; top: number; width: number; height: number } | null {
  if (!screenPoints.length) {
    return null
  }
  const xs = screenPoints.map((point) => point.x)
  const ys = screenPoints.map((point) => point.y)
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  return {
    left,
    top,
    width: right - left,
    height: bottom - top
  }
}

function getSmoothPathD(screenPoints: OverlayScreenPoint[], closePath = false): string {
  if (screenPoints.length < 2) {
    return ''
  }

  const [start] = screenPoints
  const segments = getSmoothCurveSegments(screenPoints, closePath)
  const commands = segments
    .map((segment) => `C ${segment.controlPoint1.x},${segment.controlPoint1.y} ${segment.controlPoint2.x},${segment.controlPoint2.y} ${segment.end.x},${segment.end.y}`)
    .join(' ')
  return `M ${start.x},${start.y} ${commands}${closePath ? ' Z' : ''}`
}

function shouldCloseSmoothPath(params: {
  measurementId: string | null
  mode: RenderedMeasurement['mode']
  points: MeasurementDraftPoint[]
  screenPoints: OverlayScreenPoint[]
  toolType: MeasurementToolType
}): boolean {
  if (params.toolType !== 'freeform' || params.screenPoints.length <= 2) {
    return false
  }
  if (!isUnfinishedPointSequence(params)) {
    return true
  }

  return (
    isValidMeasurement('freeform', getFinalizedPointSequencePoints(params.points)) ||
    isValidMeasurement('freeform', params.points)
  )
}

function arePointsClose(a: MeasurementDraftPoint, b: MeasurementDraftPoint): boolean {
  return Math.abs(a.x - b.x) < POINT_CLOSE_EPSILON && Math.abs(a.y - b.y) < POINT_CLOSE_EPSILON
}

function arePointSequencesClose(a: MeasurementDraftPoint[], b: MeasurementDraftPoint[]): boolean {
  return a.length === b.length && a.every((point, index) => {
    const otherPoint = b[index]
    return otherPoint != null && arePointsClose(point, otherPoint)
  })
}

function isUnfinishedPointSequence(measurement: Pick<RenderedMeasurement, 'measurementId' | 'mode' | 'toolType'>): boolean {
  return measurement.mode === 'draft' && measurement.measurementId == null && isPointSequenceMeasurement(measurement.toolType)
}

function buildRenderedMeasurement(
  key: string,
  toolType: MeasurementToolType,
  points: MeasurementDraftPoint[],
  labelLines: string[],
  mode: 'committed' | 'selected' | 'moving' | 'draft',
  presentationPolyline = false,
  outlinePoints?: MeasurementDraftPoint[],
  record?: MeasurementOverlay
): RenderedMeasurement | null {
  if (!points.length || props.imageFrame.width <= 0 || props.imageFrame.height <= 0) {
    return null
  }

  const screenPoints = points.map((point) => toOverlayScreenPoint(props.imageFrame, point))
  const isRoi = toolType === 'freeform' || toolType === 'rect' || toolType === 'ellipse'
  if (isRoi) {
    labelLines = labelLines.filter(line => allowPerimeterLabel(line, toolType, showPerimeter.value))
  }
  const projectedRoi = (toolType === 'rect' || toolType === 'ellipse') && points.length === 4
  const rectBounds = projectedRoi || toolType === 'freeform' ? getScreenBounds(screenPoints) : getOverlayRectBoundsFromScreenPoints(screenPoints)
  const handlePoints = presentationPolyline ? [] : projectedRoi ? screenPoints : getHandlePoints(toolType, screenPoints, rectBounds)
  const [a,b,,d] = screenPoints
  const roiTransform = projectedRoi ? `matrix(${b.x-a.x} ${b.y-a.y} ${d.x-a.x} ${d.y-a.y} ${a.x} ${a.y})` : undefined
  const local = props.labelViewId && record?.toolType !== 'polyline' ? record : undefined
  const draft = props.draftMeasurement as LinkedShapeDraft | null
  const anchor = (key === 'draft' && props.draftMeasurementMode !== 'selected' && local?.labelMoveToken &&
    draft?.labelMoveToken === local.labelMoveToken ? draft.labelPosition : undefined)
    ?? local?.labelPosition
  const hasAnchor = anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
  const labelPosition = hasAnchor
    ? { x: props.imageFrame.left + Math.max(8, anchor.x * props.imageFrame.width),
        y: props.imageFrame.top + Math.max(8, anchor.y * props.imageFrame.height) }
    : getLabelPosition(toolType, screenPoints, rectBounds)
  const measurementId = key === 'draft' ? props.draftMeasurement?.measurementId ?? null : key
  // A click fixes the last control and starts a coincident cursor preview.
  const last = points.length - 1
  const pathPoints = toolType === 'curve' && isUnfinishedPointSequence({ measurementId, mode, toolType }) &&
    last > 0 && points[last].x === points[last - 1].x && points[last].y === points[last - 1].y
    ? screenPoints.slice(0, -1) : screenPoints
  const closesSmoothPath = shouldCloseSmoothPath({
    measurementId,
    mode,
    points,
    screenPoints,
    toolType
  })

  return {
    key,
    measurementId,
    toolType,
    points,
    screenPoints,
    handlePoints,
    labelLines,
    labelMoveToken: !props.draftMeasurement || props.draftMeasurementMode === 'selected' ? local?.labelMoveToken : undefined,
    mode,
    automaticRoi: isRoi && !hasAnchor ? rectBounds : null,
    rectBounds: projectedRoi ? { left:0, top:0, width:1, height:1 } : rectBounds,
    roiTransform,
    presentationVertices: presentationPolyline ? screenPoints.map(p => p.x + ',' + p.y).join(' ') : undefined,
    smoothPathD:
      outlinePoints != null ? outlinePoints.map((point,i) => {
        const p = toOverlayScreenPoint(props.imageFrame,point)
        return (i ? 'L ' : 'M ') + p.x + ' ' + p.y
      }).join(' ') + (outlinePoints.length ? ' Z' : '') :
      !presentationPolyline && (toolType === 'curve' || toolType === 'freeform') && screenPoints.length >= 2
        ? getSmoothPathD(pathPoints, closesSmoothPath)
        : '',
    closesSmoothPath,
    alignmentGuide: buildAlignmentGuideGeometry(toolType, screenPoints, props.viewportTransform),
    // Selection actions need the same anchor before and after the first
    // statistics arrive. Label visibility still depends on the actual text.
    labelStyle: labelPosition
      ? {
          left: `${Math.round(labelPosition.x)}px`,
          top: `${Math.round(labelPosition.y)}px`,
          maxWidth: `${Math.max(0, props.imageFrame.width - 16)}px`,
          // Percentages in translate resolve against the rendered label, including both modality columns.
          translate: `min(0px, calc(${props.imageFrame.left + props.imageFrame.width - 8 - Math.round(labelPosition.x)}px - 100%)) min(0px, calc(${props.imageFrame.top + props.imageFrame.height - 8 - Math.round(labelPosition.y)}px - 100%))`
        }
      : null
  }
}

const renderedMeasurements = computed(() =>
  props.measurements
    .filter((measurement) => {
      const draft = props.draftMeasurement
      if (!draft || draft.measurementId || !isPointSequenceMeasurement(draft.toolType) || measurement.toolType !== draft.toolType) {
        return true
      }

      const confirmedDraftPoints = getFinalizedPointSequencePoints(draft.points)
      return !arePointSequencesClose(measurement.points, confirmedDraftPoints)
    })
    .map((measurement) =>
      buildRenderedMeasurement(
        measurement.measurementId,
        measurement.toolType === 'polyline' ? 'curve' : measurement.toolType,
        measurement.points,
        measurement.labelLines ?? [],
        'committed',
        measurement.toolType === 'polyline',
        measurement.outlinePoints,
        measurement
      )
    )
    .filter((measurement): measurement is RenderedMeasurement => measurement != null)
)

const renderedDraftMeasurement = computed(() => {
  const draft = props.draftMeasurement
  if (!draft) return null
  const record = props.measurements.find(m => m.measurementId === draft.measurementId)
  const selected = props.draftMeasurementMode === 'selected' && props.labelViewId && record?.labelMoveToken
  return buildRenderedMeasurement(
        'draft',
        props.draftMeasurement.toolType,
        selected ? record!.points : draft.points,
        (selected ? record!.labelLines : draft.labelLines) ?? [],
        props.draftMeasurementMode ?? 'draft',
        false,
        selected ? record!.outlinePoints : draftOutlinePoints.value,
        record
      )
})

const shapeShift = shallowRef<{ key: string; transform: string }>()
function previewShape(key: string, delta: MeasurementDraftPoint | null) {
  if (delta) shapeShift.value = { key, transform: `translate(${delta.x} ${delta.y})` }
  else if (shapeShift.value?.key === key) shapeShift.value = undefined
}

const draftOutlinePoints = computed(() => {
  const draft = props.draftMeasurement
  if (!draft?.measurementId || draft.toolType !== 'freeform') return undefined
  const record = props.measurements.find(m => m.measurementId === draft.measurementId)
  if (record?.outlinePoints && record.points.length === draft.points.length &&
      record.points.every((p,i) => p.x === draft.points[i].x && p.y === draft.points[i].y)) return record.outlinePoints
  return editedFreeformOutline(draft)
})

const allRenderedMeasurements = computed(() => {
  const draftMeasurement = renderedDraftMeasurement.value
  if (!draftMeasurement) {
    return renderedMeasurements.value
  }

  const committedMeasurements = draftMeasurement.measurementId
    ? renderedMeasurements.value.filter((measurement) => measurement.measurementId !== draftMeasurement.measurementId)
    : renderedMeasurements.value

  return [...committedMeasurements, draftMeasurement]
})

// In landscape the side tools and reference panes can leave less than
// one third of the screen for the primary plane.
const splitMprReadout = computed(() => props.mobileMpr && props.viewportSize && props.viewportSize.width < 220)

const selectedActions = computed(() => {
  const measurement = renderedDraftMeasurement.value
  if (!measurement || measurement.mode !== 'selected' || !measurement.measurementId) {
    return null
  }

  const anchorX = measurement.labelStyle
    ? Number.parseFloat(measurement.labelStyle.left)
    : measurement.handlePoints[0]?.x ?? measurement.screenPoints[0]?.x ?? props.imageFrame.left + 12
  const anchorY = measurement.labelStyle
    ? Number.parseFloat(measurement.labelStyle.top) - 42
    : (measurement.handlePoints[0]?.y ?? measurement.screenPoints[0]?.y ?? props.imageFrame.top + 12) - 42

  const minLeft = props.imageFrame.left + 8
  const maxLeft = Math.max(props.imageFrame.left + props.imageFrame.width - 128, minLeft)
  const minTop = props.imageFrame.top + 8
  const maxTop = Math.max(props.imageFrame.top + props.imageFrame.height - 36, minTop)

  const left = Math.round(Math.max(minLeft, Math.min(maxLeft, anchorX)))
  const top = Math.round(Math.max(minTop, Math.min(maxTop, anchorY)))
  // Touch browsers expand small button hit areas. Leave room around every edit handle.
  const candidates = [[left,top],[left,minTop],[left,maxTop],[minLeft,minTop],
    [maxLeft,minTop],[minLeft,maxTop],[maxLeft,maxTop]]
  const clearHandles = ([x, y]: number[]) => measurement.handlePoints.every(p =>
    p.x < x - 24 || p.x > x + 108 || p.y < y - 24 || p.y > y + 66)
  const fallback = candidates.find(clearHandles) ?? candidates[0]
  // The two 32px controls share a 4px gap, padding and a 1px border.
  const width = 82, height = 42
  const viewport = props.viewportSize
  const guides = props.labelGuides
  if (props.mobileMpr && measurement.automaticRoi && guides?.length && viewport) {
    // Keep the buttons above the handles if possible. On a short phone
    // also try the strip beside the left orientation marker.
    // Leave the strip above the contour for the two-column readout.
    // Try the gap below the scale and beside the lower-left corner first.
    if (splitMprReadout.value) {
      const bottom = measurement.automaticRoi.top + measurement.automaticRoi.height
      for (const r of guides) {
        const y = r.top + r.height + 3
        if (y > bottom) candidates.unshift([viewport.width - width - 3, y])
      }
    }
    const mid = (viewport.height - height) / 2 - 3
    for (const r of guides) {
      const y = r.top + r.height + 3
      if (y + height < measurement.automaticRoi.top) candidates.push([left, y])
      candidates.push([r.left - width - 3, top])
    }
    const gap = viewport.height < 250 ? 2 : 3
    for (const x of guides.map(r => r.left + r.width + gap).sort((a, b) => a - b)) candidates.push([x, mid])
    const point = candidates.find(([x, y]) => x >= 0 && y >= 0 && x + width <= viewport.width &&
      y + height <= viewport.height && clearHandles([x, y]) && guides.every(r =>
        r.left >= x + width + 2 || r.left + r.width <= x - 2 || r.top >= y + height + 2 || r.top + r.height <= y - 2))
    if (point) return { left: point[0], top: point[1], width, height }
  }
  return { left: fallback[0], top: fallback[1], width, height }
})

const statisticsGuides = computed(() => {
  const menu = selectedActions.value
  if (!props.mobileMpr || !menu) return props.labelGuides
  const handles = renderedDraftMeasurement.value?.handlePoints ?? []
  return [menu, ...(props.labelGuides ?? []), ...handles.map(p => ({
    left: p.x - 5, top: p.y - 5, width: 10, height: 10
  }))]
})

function getOuterStroke(measurement: RenderedMeasurement): string {
  return measurement.mode === 'committed' ? committedStrokeOuter : draftStrokeOuter
}

function getInnerStroke(measurement: RenderedMeasurement): string {
  return measurement.mode === 'committed'
    ? measurementStylePreference.value.completedColor
    : measurementStylePreference.value.editingColor
}

function compactRoi(measurement: RenderedMeasurement) {
  const { width, height } = props.viewportSize ?? props.imageFrame
  // Keep the same dimensions after dragging a label to a saved anchor.
  const roi = ['rect', 'ellipse', 'freeform'].includes(measurement.toolType)
  // The reference strip can reduce the primary MPR pane below 250px.
  // Keep the smaller card when expanding it so the slice number stays readable.
  return roi && (props.mobileMpr ? width < 580 : width < 520 && height >= 300) &&
    measurement.labelLines.length >= 4 && measurement.labelLines.length <= 8
}

const compactMpr = computed(() => {
  if (!props.mobileMpr || !props.viewportSize) return
  const { width, height } = props.viewportSize
  if (splitMprReadout.value) return 'short-mpr-roi split-mpr-roi'
  if (height < 250) return 'short-mpr-roi shallow-mpr-roi'
  if (width < 320 || height < 320) return 'short-mpr-roi'
  if (width < 380) return 'narrow-mpr-roi'
})

function getLabelClass(measurement: RenderedMeasurement): string {
  const focusClass =
    props.focusState === 'focus'
      ? 'ring-1 ring-cyan-200/22 shadow-[0_18px_34px_rgba(0,0,0,0.4)]'
      : props.focusState === 'context'
        ? 'border-slate-600/35 bg-[rgba(7,12,18,0.92)] text-slate-100 shadow-[0_8px_18px_rgba(0,0,0,0.18)]'
        : ''
  if (measurement.mode === 'selected' || measurement.mode === 'moving') {
    return `z-[12] border-amber-300/60 bg-[rgba(40,20,6,0.97)] text-amber-50 shadow-[0_16px_32px_rgba(0,0,0,0.4)] ${focusClass}`
  }
  return measurement.mode !== 'committed'
    ? `border-amber-300/60 bg-[rgba(40,20,6,0.94)] text-amber-50 ${focusClass}`
    : `border-sky-300/50 bg-[rgba(7,16,28,0.92)] text-slate-50 ${focusClass}`
}

function getOuterStrokeDasharray(measurement: RenderedMeasurement): string | undefined {
  return getMeasurementLineStyle(measurement) === 'dash' ? getMeasurementDasharray(measurement) : undefined
}

function getInnerStrokeDasharray(measurement: RenderedMeasurement): string | undefined {
  return getMeasurementLineStyle(measurement) === 'dash' ? getMeasurementDasharray(measurement) : undefined
}

function getMeasurementLineStyle(measurement: RenderedMeasurement): 'solid' | 'dash' {
  return measurement.mode === 'committed'
    ? measurementStylePreference.value.completedLineStyle
    : measurementStylePreference.value.editingLineStyle
}

function getInnerStrokeWidth(): number {
  return measurementStylePreference.value.lineWidth
}

function getOuterStrokeWidth(): number {
  return measurementStylePreference.value.lineWidth + 2.5
}

function getMeasurementDasharray(measurement: RenderedMeasurement): string {
  const width = measurementStylePreference.value.lineWidth
  const dash = measurement.mode === 'committed' ? Math.max(8, width * 4) : Math.max(10, width * 4)
  const gap = Math.max(6, width * 2.8)
  return `${dash} ${gap}`
}

const handleMeasurement = computed(() => {
  const draft = renderedDraftMeasurement.value
  return props.hideDraftHandles && draft?.mode === 'draft' && draft.toolType === 'freeform' ? null : draft
})

function getShapeFill(measurement: RenderedMeasurement): string {
  if (isUnfinishedPointSequence(measurement)) {
    return 'none'
  }
  if (measurement.mode === 'moving') {
    return hexToRgba(measurementStylePreference.value.editingColor, 0.18)
  }
  if (measurement.mode === 'selected') {
    return hexToRgba(measurementStylePreference.value.editingColor, 0.1)
  }
  return 'none'
}

function hexToRgba(color: string, opacity: number): string {
  const normalized = /^#[\da-f]{6}$/i.test(color) ? color.slice(1) : 'ffb84d'
  const red = parseInt(normalized.slice(0, 2), 16)
  const green = parseInt(normalized.slice(2, 4), 16)
  const blue = parseInt(normalized.slice(4, 6), 16)
  return `rgba(${red},${green},${blue},${opacity})`
}

function parseLabelLine(line: string): ParsedLabelLine {
  const normalized = line.trim()
  const match = normalized.match(/^((?:(?:CT|PET)\s+)?[A-Za-z][A-Za-z/-]*)\s+(.+)$/)
  if (!match) {
    return {
      key: null,
      value: normalized
    }
  }

  return {
    key: match[1] === 'Perimeter' ? overlayCopy.value.perimeter : match[1],
    value: match[2]
  }
}

// A single, explicit unit above the four statistics saves several wrapped
// lines in a narrow pane. Keep every original unit in the accessible text.
function labelRows(measurement: RenderedMeasurement) {
  const rows = measurement.labelLines.map(parseLabelLine)
  if (!compactRoi(measurement)) return rows
  const tail = rows.slice(-4)
  if (tail.map(r => r.key).join() !== 'Mean,Min,Max,SD') return rows
  const units = tail.map(r => r.value.match(/^\S+(\s+.+)$/)?.[1])
  const suffix = units[0]
  if (!suffix || suffix.length < 6 || !units.every(u => u === suffix)) return rows
  tail[0].heading = suffix.trim()
  for (const row of tail) {
    row.value = row.value.slice(0, -suffix.length)
    row.suffix = suffix
  }
  return rows
}
</script>

<template>
  <div
    class="pointer-events-none absolute inset-0"
    :class="props.focusState === 'focus' ? 'z-[11]' : 'z-[4]'"
  >
    <svg
      class="absolute inset-0 transition-opacity duration-150"
      :class="{ 'opacity-[0.48]': props.focusState === 'context' }"
      aria-hidden="true"
      shape-rendering="geometricPrecision"
      width="100%"
      height="100%"
      preserveAspectRatio="none"
    >
      <g v-for="measurement in allRenderedMeasurements" :key="measurement.key"
        :transform="shapeShift?.key === measurement.key ? shapeShift.transform : undefined">
        <polyline v-if="measurement.presentationVertices" data-presentation-path
          :points="measurement.presentationVertices" fill="none" stroke-linejoin="round"
          :stroke="getInnerStroke(measurement)" :stroke-width="getInnerStrokeWidth()" />
        <g v-else-if="isTwoPointLineMeasurement(measurement.toolType) && measurement.screenPoints.length >= 2">
          <line
            v-if="measurement.alignmentGuide"
            class="alignment-reference-line"
            :x1="measurement.alignmentGuide.x1"
            :y1="measurement.alignmentGuide.y1"
            :x2="measurement.alignmentGuide.x2"
            :y2="measurement.alignmentGuide.y2"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="Math.max(1, getInnerStrokeWidth() * 0.7)"
            stroke-dasharray="5 5"
            opacity="0.78"
          />
          <path
            v-if="measurement.alignmentGuide?.arcPath"
            class="alignment-angle-arc"
            :d="measurement.alignmentGuide.arcPath"
            fill="none"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="Math.max(1.25, getInnerStrokeWidth() * 0.8)"
            stroke-linecap="round"
          />
          <line
            :x1="measurement.screenPoints[0].x"
            :y1="measurement.screenPoints[0].y"
            :x2="measurement.screenPoints[1].x"
            :y2="measurement.screenPoints[1].y"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <line
            :x1="measurement.screenPoints[0].x"
            :y1="measurement.screenPoints[0].y"
            :x2="measurement.screenPoints[1].x"
            :y2="measurement.screenPoints[1].y"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

        <g v-else-if="measurement.toolType === 'rect' && measurement.rectBounds" :transform="measurement.roiTransform">
          <rect
            vector-effect="non-scaling-stroke"
            :x="measurement.rectBounds.left"
            :y="measurement.rectBounds.top"
            :width="measurement.rectBounds.width"
            :height="measurement.rectBounds.height"
            :fill="getShapeFill(measurement)"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <rect
            vector-effect="non-scaling-stroke"
            :x="measurement.rectBounds.left"
            :y="measurement.rectBounds.top"
            :width="measurement.rectBounds.width"
            :height="measurement.rectBounds.height"
            :fill="getShapeFill(measurement)"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

        <g v-else-if="measurement.toolType === 'ellipse' && measurement.rectBounds" :transform="measurement.roiTransform">
          <ellipse
            vector-effect="non-scaling-stroke"
            :cx="measurement.rectBounds.left + measurement.rectBounds.width / 2"
            :cy="measurement.rectBounds.top + measurement.rectBounds.height / 2"
            :rx="measurement.rectBounds.width / 2"
            :ry="measurement.rectBounds.height / 2"
            :fill="getShapeFill(measurement)"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <ellipse
            vector-effect="non-scaling-stroke"
            :cx="measurement.rectBounds.left + measurement.rectBounds.width / 2"
            :cy="measurement.rectBounds.top + measurement.rectBounds.height / 2"
            :rx="measurement.rectBounds.width / 2"
            :ry="measurement.rectBounds.height / 2"
            :fill="getShapeFill(measurement)"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

        <g v-else-if="measurement.toolType === 'angle'">
          <line
            v-if="measurement.screenPoints.length >= 2"
            :x1="measurement.screenPoints[0].x"
            :y1="measurement.screenPoints[0].y"
            :x2="measurement.screenPoints[1].x"
            :y2="measurement.screenPoints[1].y"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <line
            v-if="measurement.screenPoints.length >= 2"
            :x1="measurement.screenPoints[0].x"
            :y1="measurement.screenPoints[0].y"
            :x2="measurement.screenPoints[1].x"
            :y2="measurement.screenPoints[1].y"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
          <line
            v-if="measurement.screenPoints.length >= 3"
            :x1="measurement.screenPoints[1].x"
            :y1="measurement.screenPoints[1].y"
            :x2="measurement.screenPoints[2].x"
            :y2="measurement.screenPoints[2].y"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <line
            v-if="measurement.screenPoints.length >= 3"
            :x1="measurement.screenPoints[1].x"
            :y1="measurement.screenPoints[1].y"
            :x2="measurement.screenPoints[2].x"
            :y2="measurement.screenPoints[2].y"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

        <g v-else-if="measurement.toolType === 'curve' && measurement.screenPoints.length >= 2">
          <path
            :d="measurement.smoothPathD"
            fill="none"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <path
            :d="measurement.smoothPathD"
            fill="none"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

        <g v-else-if="measurement.toolType === 'freeform' && measurement.screenPoints.length >= 2" :data-freeform-controls="measurement.points.length">
          <path
            :d="measurement.smoothPathD"
            :fill="measurement.closesSmoothPath ? getShapeFill(measurement) : 'none'"
            :stroke="getOuterStroke(measurement)"
            :stroke-width="getOuterStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getOuterStrokeDasharray(measurement)"
          />
          <path
            :d="measurement.smoothPathD"
            :fill="measurement.closesSmoothPath ? getShapeFill(measurement) : 'none'"
            :stroke="getInnerStroke(measurement)"
            :stroke-width="getInnerStrokeWidth()"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-dasharray="getInnerStrokeDasharray(measurement)"
          />
        </g>

      </g>
    </svg>

    <MeasurementLabelBox
      v-for="measurement in allRenderedMeasurements"
      :key="`${measurement.key}-label`"
      v-show="measurement.labelLines.length && measurement.labelStyle"
      class="absolute z-[5] w-max rounded-lg border px-2 text-[12px] shadow-[0_10px_24px_rgba(0,0,0,0.28)] [text-rendering:geometricPrecision] [transform:translateZ(0)]"
      :class="[getLabelClass(measurement), { 'compact-roi': compactRoi(measurement) }, compactMpr,
        imageFrame.height < 255 && measurement.labelLines.length > 4
        ? 'py-0.5 leading-[13px]' : 'py-1 leading-4']"
      :label-guides="statisticsGuides"
      :automatic-roi="measurement.automaticRoi"
      :viewport-size="viewportSize"
      :placement="measurement.labelStyle"
      :frame="imageFrame"
      :view-id="labelViewId"
      :measurement-id="measurement.measurementId"
      :token="measurement.labelMoveToken"
      @shape-preview="previewShape(measurement.key, $event)"
    >
      <template v-for="(row, index) in labelRows(measurement)" :key="index">
        <div v-if="row.heading" aria-hidden="true" class="roi-stat-unit">{{ row.heading }}</div>
        <div
          class="font-mono whitespace-nowrap"
          :class="
            row.key
              ? (/^(CT|PET|Perimeter) /.test(measurement.labelLines[index])
                ? 'grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-2'
                : ['grid grid-cols-[2.8rem_minmax(0,1fr)] items-baseline gap-x-0.5',
                  imageFrame.width < 500 ? 'min-w-[6.5rem]' : 'min-w-[11.5rem]'])
              : 'block w-fit'
          "
        >
          <template v-if="row.key">
            <span class="text-slate-300/78">{{ row.key }}</span>
            <span class="text-right">{{ row.value }}<span v-if="row.suffix" class="sr-only">{{ row.suffix }}</span></span>
          </template>
          <span v-else class="col-span-2">{{ row.value }}</span>
        </div>
      </template>
    </MeasurementLabelBox>

    <!-- A movable label may overlap a selected handle after rotating or mirroring the view. -->
    <svg v-if="handleMeasurement" data-measurement-handles class="pointer-events-none absolute inset-0 z-[13]"
      width="100%" height="100%" aria-hidden="true">
      <g :transform="shapeShift?.key === handleMeasurement.key ? shapeShift.transform : undefined">
        <g v-for="(point, index) in handleMeasurement.handlePoints" :key="index">
          <circle v-if="handleMeasurement.mode === 'selected' && handleMeasurement.labelMoveToken"
            class="pointer-events-auto" :cx="point.x" :cy="point.y" :r="MEASUREMENT_HIT_RADIUS_PX" fill="transparent" />
          <circle data-measurement-handle :cx="point.x" :cy="point.y" r="4"
            :fill="measurementStylePreference.editingColor" :stroke="draftStrokeOuter" stroke-width="1.25" />
        </g>
      </g>
    </svg>

    <div
      v-if="selectedActions"
      :key="renderedDraftMeasurement?.measurementId ?? undefined"
      class="pointer-events-auto absolute z-[14] inline-flex items-center gap-1 rounded-xl border border-amber-300/45 bg-[rgba(23,14,7,0.97)] px-1.5 py-1 shadow-[0_18px_34px_rgba(0,0,0,0.42)] backdrop-blur"
      :class="props.focusState === 'focus' ? 'ring-1 ring-amber-200/24' : ''"
      :style="{ left: selectedActions.left + 'px', top: selectedActions.top + 'px' }"
      @pointerdown.stop
      @pointerup.stop
      @pointercancel.stop
    >
      <button
        type="button"
        class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/6 text-amber-50 transition hover:bg-amber-300/14"
        :title="overlayCopy.copy"
        :aria-label="overlayCopy.copyMeasurement"
        @click.stop="emit('copySelectedMeasurement')"
      >
        <AppIcon name="copy" :size="16" />
      </button>
      <button
        type="button"
        class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-300/18 bg-red-400/10 text-red-100 transition hover:bg-red-400/18"
        :title="overlayCopy.delete"
        :aria-label="overlayCopy.deleteMeasurement"
        @click.stop="emit('deleteSelectedMeasurement', renderedDraftMeasurement?.measurementId ?? undefined)"
      >
        <AppIcon name="trash" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Keep all significant digits and units. A hanging key lets long SUV units use
   the next full line instead of taking the whole width of a small fusion pane. */
.compact-roi {
  width: max(103px, 25%);
  padding: 3px 4px;
  line-height: 13.5px;
}
.compact-roi.narrow-mpr-roi {
  width: 27%;
  font-size: 11px;
  line-height: 12px;
  padding: 2px;
}
.compact-roi.short-mpr-roi {
  width: min(27%, 81px);
  font-size: 10px;
  line-height: 10.5px;
  padding: 1px 2px;
}
.compact-roi.shallow-mpr-roi {
  width: min(23%, 81px);
}
.compact-roi.split-mpr-roi {
  display: grid;
  width: min(112px, 100%);
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 4px;
}
.compact-roi .roi-stat-unit {
  grid-column: 1 / -1;
  margin-top: 1px;
  border-top: 1px solid #94a3b866;
  text-align: right;
}
.compact-roi > div {
  display: flow-root;
  min-width: 0;
  font-family: Arial, sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: normal;
}
.compact-roi > div > span:first-child:not(:only-child) {
  float: left;
  padding-right: 3px;
}
.compact-roi .text-right {
  display: block;
  text-wrap: balance;
}
</style>
