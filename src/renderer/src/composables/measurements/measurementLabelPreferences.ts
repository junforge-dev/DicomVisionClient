import type { RoiStatPreference } from '../ui/useUiPreferences'
import type { MeasurementDraft, MeasurementOverlay, MeasurementToolType } from '../../types/viewer'

const ROI_TOOL_TYPES = new Set<MeasurementToolType>(['rect', 'ellipse', 'freeform'])

export function roiStatOptionLabel(option: RoiStatPreference, zh: boolean): string {
  return option.key === 'perimeter' ? (zh ? '周长（自由手绘 ROI）' : 'Perimeter (freeform ROI)') : option.label
}

// Both producers supply the distance. Never infer it from rounded Area/Size text.
export function allowPerimeterLabel(line: string, tool: MeasurementToolType, enabled: boolean): boolean {
  if (!/^\s*(?:(?:CT|PET)\s+)?Perimeter\b/i.test(line)) return true
  return tool === 'freeform' && enabled && /^Perimeter\s+(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?\s+(?:mm|px)$/i.test(line.trim())
}

interface ParsedLabelLine {
  key: string | null
  value: string
}

interface ParsedSizeLine {
  widthValue: string
  heightValue: string
}

function parseLabelLine(line: string): ParsedLabelLine {
  const normalized = line.trim().replace(/^(?:CT|PET)\s+/i, '')
  const match = normalized.match(/^([A-Za-z][A-Za-z/-]*)\s+(.+)$/)
  if (!match) {
    return {
      key: null,
      value: normalized
    }
  }

  return {
    key: match[1],
    value: match[2]
  }
}

function appendSharedUnit(primary: string, secondary: string): string {
  // Copy only the unit token. The two numbers are already formatted for display.
  const numberPrefix = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i
  if (primary.match(numberPrefix)?.[0] !== primary) return primary
  const unit = secondary.replace(numberPrefix, '').trim()
  return /^[A-Za-z%][A-Za-z0-9^/%.-]*$/.test(unit) ? `${primary} ${unit}` : primary
}

function parseSizeLine(line: string): ParsedSizeLine | null {
  const match = line.trim().match(/^Size\s+(.+?)\s*\*\s*(.+)$/i)
  if (!match) {
    return null
  }

  const widthValue = appendSharedUnit(match[1].trim(), match[2].trim())
  return {
    widthValue,
    heightValue: match[2].trim()
  }
}

function buildEnabledStatKeySet(roiStatOptions: RoiStatPreference[]): Set<string> {
  return new Set(roiStatOptions.filter((item) => item.enabled).map((item) => item.key.toLowerCase()))
}

function normalizeLabelKey(key: string): string {
  const normalized = key.trim().toLowerCase()
  return normalized === 'sd' ? 'stddev' : normalized
}

export function filterMeasurementLabelLines(
  toolType: MeasurementToolType,
  labelLines: string[],
  roiStatOptions: RoiStatPreference[]
): string[] {
  if (!ROI_TOOL_TYPES.has(toolType)) {
    return labelLines
  }

  const enabledStatKeys = buildEnabledStatKeySet(roiStatOptions)

  return labelLines.flatMap((line) => {
    if (!allowPerimeterLabel(line, toolType, enabledStatKeys.has('perimeter'))) return []
    const sizeLine = parseSizeLine(line)
    if (sizeLine) {
      const nextLines: string[] = []
      if (enabledStatKeys.has('width')) {
        nextLines.push(`Width ${sizeLine.widthValue}`)
      }
      if (enabledStatKeys.has('height')) {
        nextLines.push(`Height ${sizeLine.heightValue}`)
      }
      return nextLines
    }

    const parsed = parseLabelLine(line)
    if (!parsed.key) {
      return line
    }

    return enabledStatKeys.has(normalizeLabelKey(parsed.key)) ? line : []
  })
}

export function filterMeasurementOverlayByPreferences(
  measurement: MeasurementOverlay,
  roiStatOptions: RoiStatPreference[]
): MeasurementOverlay {
  if (measurement.toolType === 'polyline') return measurement
  return {
    ...measurement,
    labelLines: filterMeasurementLabelLines(measurement.toolType, measurement.labelLines ?? [], roiStatOptions)
  }
}

export function filterMeasurementDraftByPreferences(
  draft: MeasurementDraft | null,
  roiStatOptions: RoiStatPreference[]
): MeasurementDraft | null {
  if (!draft) {
    return null
  }

  return {
    ...draft,
    labelLines: filterMeasurementLabelLines(draft.toolType, draft.labelLines ?? [], roiStatOptions)
  }
}
